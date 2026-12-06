export class WheelAccumulator {
  constructor() {
    this.amount = 0;
    this.last = 0;
  }
  consume(event, now) {
    if (now - this.last > 220) this.amount = 0;
    this.last = now;
    const delta = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 240 : 1);
    if (this.amount * delta < 0) this.amount = 0;
    this.amount += delta;
    const steps = Math.max(-3, Math.min(3, Math.trunc(this.amount / 120))) || 0;
    this.amount -= steps * 120;
    return steps;
  }
}
