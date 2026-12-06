const intersects=(a,b)=>a.x<b.x+b.w && a.x+a.w>b.x && a.y<b.y+b.h && a.y+a.h>b.y;

// Camera updates only change demand. Work already in flight may finish and be
// displayed during the gesture; moving again never invalidates a usable tile.
export class ProgressiveVectorTiles {
  constructor({load,show,remove,hide=()=>{},onCoverage=()=>{},limit=48,concurrency=2,now=Date.now,clipFallback=false,tilePixels=512}) {
    Object.assign(this,{load,show,remove,hide,onCoverage,limit,concurrency,now,clipFallback,tilePixels});
    this.entries=new Map();this.wanted=[];this.running=0;this.epoch=0;
  }
  clear(){this.epoch++;for(const entry of this.entries.values())this.remove(entry);this.entries.clear();this.wanted=[];this.sourceKey=null;this.displayScale=null;this.viewBox=null;this.onCoverage(false);}
  update({sourceKey,box,scale,...context}) {
    if(this.sourceKey!==sourceKey){this.clear();this.sourceKey=sourceKey;}
    if(!(scale>0)||![box.x,box.y,box.w,box.h].every(Number.isFinite)||box.w<=0||box.h<=0)return;
    // A polar horizon can span thousands of world tiles. Coarsen the tile
    // level until the entire visible window fits a bounded working set.
    let level=Math.round(Math.log2(scale)*2)/2,tileScale=2**level,span=this.tilePixels/tileScale;
    while((Math.ceil(box.w/span)+2)*(Math.ceil(box.h/span)+2)>36){level--;tileScale=2**level;span=this.tilePixels/tileScale;}
    const wanted=[];
    for(let y=Math.floor(box.y/span);y<=Math.floor((box.y+box.h)/span);y++)
      for(let x=Math.floor(box.x/span);x<=Math.floor((box.x+box.w)/span);x++) {
        const key=[sourceKey,level,x,y].join(':');
        const core={x:x*span,y:y*span,w:span,h:span};
        const priority=Math.hypot(core.x+span/2-box.x-box.w/2,core.y+span/2-box.y-box.h/2);
        wanted.push({key,box:core,scale:tileScale,pixels:this.tilePixels,priority,...context});
      }
    this.wanted=wanted.sort((a,b)=>a.priority-b.priority).slice(0,36);
    this.viewBox = box;
    this.targetScale = tileScale;
    for(const entry of this.entries.values()) {
      // A subsequent camera update can retry a temporary failure, with a
      // bounded delay. Never restart it from the completion loop itself.
      if(entry.error&&entry.retryAt<=this.now())entry.retryReady=true;
    }
    this.updateVisibility();
    this.prune();this.pump();
  }
  updateVisibility() {
    if (!this.viewBox) return;
    const complete = this.wanted.every(tile => this.entries.get(tile.key)?.image);
    const fallback = !complete && this.displayScale != null && this.displayScale !== this.targetScale &&
      [...this.entries.values()].some(tile => tile.image && tile.scale === this.displayScale && intersects(tile.box, this.viewBox));
    if (!fallback) this.displayScale = this.targetScale;
    const replacements = fallback && this.clipFallback
      ? this.wanted.flatMap(tile => this.entries.get(tile.key)?.image ? [tile.box] : []) : [];
    for (const tile of this.entries.values()) {
      if (!tile.image) continue;
      if (tile.scale === this.displayScale && intersects(tile.box, this.viewBox))
        this.show(tile, replacements.filter(box => intersects(box, tile.box)));
      else if (replacements.length && tile.scale === this.targetScale && intersects(tile.box, this.viewBox)) this.show(tile);
      else this.hide(tile);
    }
    this.onCoverage(complete);
  }
  prune(){
    const keys=new Set(this.wanted.map(tile=>tile.key));
    for(const [key,entry] of this.entries){
      if(this.entries.size<=this.limit)break;
      if(keys.has(key)||entry.loading||entry.image&&entry.scale===this.displayScale&&this.viewBox&&intersects(entry.box,this.viewBox))continue;
      this.remove(entry);this.entries.delete(key);
    }
  }
  pump() {
    while(this.running<this.concurrency) {
      const tile=this.wanted.find(tile=>!this.entries.has(tile.key)||this.entries.get(tile.key).retryReady);if(!tile)break;
      const prior=this.entries.get(tile.key),failures=prior?.failures||0;
      const epoch=this.epoch;delete tile.error;tile.retryReady=false;tile.loading=true;this.entries.set(tile.key,tile);this.running++;
      const failed=error=>{tile.error=error;tile.failures=failures+1;tile.retryAt=this.now()+Math.min(30000,1000*2**Math.min(tile.failures-1,5));};
      Promise.resolve().then(()=>this.load(tile)).then(image=>{
        if(epoch!==this.epoch){image?.close?.();return;}
        if(!image){failed(Error('Tile was unavailable'));return;}
        tile.image=image;this.entries.delete(tile.key);this.entries.set(tile.key,tile);
        this.updateVisibility();
      }).catch(failed).finally(()=>{tile.loading=false;this.running--;this.prune();this.pump();});
    }
  }
}
