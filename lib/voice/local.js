// Serial job queue in front of an engine child process.
const path = require('node:path');
const { fork } = require('node:child_process');

class Engine {
  constructor(kind, { idleMs = 0 } = {}) {
    this.kind = kind;
    this.idleMs = idleMs;
    this.queue = [];
    this.current = null;
    this.child = null;
    this.failedAt = 0;
    this.seq = 0;
  }

  get broken() { return Date.now() - this.failedAt < 60_000; }

  /** input null just loads the model. `signal` drops the job if it has not started. */
  run(input, signal) {
    return new Promise((resolve, reject) => {
      this.queue.push({ id: ++this.seq, input, signal, resolve, reject });
      this._next();
    });
  }

  _spawn() {
    const child = fork(path.join(__dirname, 'engine.js'), [this.kind], { serialization: 'advanced', execArgv: [] });
    child.on('message', (msg) => {
      const job = this.current;
      if (!job || msg.id !== job.id) return;
      if (msg.error) { this.failedAt = Date.now(); job.reject(new Error(msg.error)); }
      else { this.failedAt = 0; job.resolve(msg.result); }
      this._done();
    });
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.current) {
        this.failedAt = Date.now();
        this.current.reject(new Error(`${this.kind} engine stopped`));
        this._done();
      }
    });
    child.on('error', () => {});
    child.unref();
    child.channel?.unref();
    this.child = child;
    return child;
  }

  _next() {
    if (this.current) return;
    let job;
    while ((job = this.queue.shift()) && job.signal?.aborted) job.reject(new Error('cancelled'));
    if (!job) return;
    this.current = job;
    clearTimeout(this.idle);
    const child = this.child || this._spawn();
    child.channel?.ref();
    // First run may download the model, so the limit is generous.
    this.timeout = setTimeout(() => child.kill('SIGKILL'), 300_000);
    child.send({ id: job.id, input: job.input }, (error) => { if (error) child.kill('SIGKILL'); });
  }

  _done() {
    clearTimeout(this.timeout);
    this.current = null;
    this.child?.channel?.unref();
    if (this.queue.length) this._next();
    else if (this.idleMs && this.child) {
      this.idle = setTimeout(() => this.stop(), this.idleMs);
      this.idle.unref();
    }
  }

  stop() {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = null;
    child?.kill();
    clearTimeout(this.timeout);
    const jobs = [this.current, ...this.queue].filter(Boolean);
    this.current = null;
    this.queue = [];
    jobs.forEach((j) => j.reject(new Error('stopped')));
  }
}

module.exports = { Engine };
