// One idle prefetch lane and one optional foreground lane, sharing one promise per model.
export function createModelQueue(load, onSettled) {
  const templates = new Map();
  const jobs = new Map();
  let pending = [];
  let active = 0;
  let idleScheduled = false;
  let started = false;
  let reported = false;
  // P15：允许外部订阅「全部预热完毕」事件（onSettled 回调在模块顶层定义时 game 尚未构造）
  const idleListeners = new Set();
  function emitSettled(map) {
    if (started && !reported && !jobs.size) {
      reported = true;
      onSettled(templates);
      for (const fn of idleListeners) fn(map);
    }
  }

  function schedule() {
    if (!started || idleScheduled || active || !pending.length) return;
    idleScheduled = true;
    const run = () => {
      idleScheduled = false;
      if (!active && pending.length) begin(pending.shift());
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 500 });
    else setTimeout(run, 50);
  }

  function begin(job) {
    job.running = true;
    active++;
    Promise.resolve().then(() => load(job.id, job.progress)).catch((err) => {
      console.warn('[racing] GLB 加载失败', job.id, err);
      return null;
    }).then((template) => {
      templates.set(job.id, template);
      jobs.delete(job.id);
      active--;
      job.resolve(template);
      const next = pending[0];
      if (next?.urgent && active < 2) begin(pending.shift());
      schedule();
      emitSettled(templates);
    });
  }

  function queue(id, progress) {
    if (jobs.has(id)) return jobs.get(id);
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    const job = { id, promise, resolve, progress, running: false, urgent: false };
    jobs.set(id, job);
    pending.push(job);
    return job;
  }

  return {
    getTemplate: (id) => templates.get(id) ?? null,
    isSettled: (id) => templates.has(id),
    request(id, progress) {
      if (templates.has(id)) return Promise.resolve(templates.get(id));
      const job = queue(id, progress);
      if (!job.running) {
        pending = pending.filter((item) => item !== job);
        job.urgent = true;
        if (active < 2) begin(job);
        else pending.unshift(job);
      }
      return job.promise;
    },
    warm(ids) {
      for (const id of ids) if (!templates.has(id)) queue(id);
      started = true;
      schedule();
      emitSettled(templates);
    },
    onIdle(fn) { idleListeners.add(fn); return () => idleListeners.delete(fn); },
  };
}
