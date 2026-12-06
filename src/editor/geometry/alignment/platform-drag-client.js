// Keep at most one active solve and the newest pending pointer position.
// Old replies may update a held preview, but can never commit a newer pointer.
export class PlatformDragClient {
  constructor(createWorker = () => new Worker(new URL('./platform-drag-worker.js', import.meta.url), { type: 'module' })) {
    this.createWorker = createWorker;
    this.serial = 0;
  }
  warm() {
    if (this.worker || this.unavailable) return;
    try {
      const worker = this.worker = this.createWorker();
      worker.onmessage = ({ data }) => {
        if (data.ready) { this.ready = true; this.pump(); return; }
        if (data.id !== this.active?.id) return;
        const task = this.active; this.active = null;
        if (data.error) { this.fail(task); return; }
        if (task.epoch === this.epoch) task.complete(data.edit);
        this.pump();
      };
      worker.onerror = () => this.fail(this.active);
    } catch { this.fail(); }
  }
  solve(input, complete, fallback) {
    this.pending = { ...input, complete, fallback, id: ++this.serial, epoch: this.epoch };
    this.warm(); this.pump();
  }
  pump() {
    if (this.active || !this.pending) return;
    if (!this.unavailable && !this.ready) return;
    const task = this.pending; this.pending = null;
    if (this.unavailable) { task.complete(task.fallback()); return; }
    this.active = task;
    try {
      const context = this.context === task.context ? null : task.context;
      this.worker.postMessage({ id: task.id, context, featureId: task.featureId, edit: task.edit });
      this.context = task.context;
    } catch { this.fail(task); }
  }
  fail(task) {
    this.worker?.terminate(); this.worker = null; this.ready = false; this.context = null;
    this.active = null; this.unavailable = true;
    if (!this.pending && task?.epoch === this.epoch) this.pending = task;
    this.pump();
  }
  cancel() {
    this.epoch = (this.epoch || 0) + 1;
    this.pending = null;
  }
}
