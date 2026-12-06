// JSON project records are compared without serializing large coordinate maps.
// Record insertion order and omitted undefined properties are not map data;
// array order, coordinates and topology remain significant.
export function sameProjectState(a,b) {
  if(a===b)return true;
  if(a==null||b==null||typeof a!=='object'||typeof b!=='object')return false;
  const array=Array.isArray(a);
  if(array!==Array.isArray(b))return false;
  if(array) {
    if(a.length!==b.length)return false;
    for(let i=0;i<a.length;i++)if(!sameProjectState(a[i]??null,b[i]??null))return false;
    return true;
  }
  const keys=Object.keys(a).filter(key=>a[key]!==undefined),other=Object.keys(b).filter(key=>b[key]!==undefined);
  if(keys.length!==other.length)return false;
  for(const key of keys)if(!Object.hasOwn(b,key)||!sameProjectState(a[key],b[key]))return false;
  return true;
}
