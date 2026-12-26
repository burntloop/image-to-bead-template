// Runs the heavy work in a background worker so the page stays responsive. If the browser won't start one,
// the same code runs on the page itself.

import { analyzeImage, convertImage } from './convert.js';
import { buildPatternPdf } from './pdf.js';

function createTasks() {
  let image = null;
  return {
    image(next) {
      image = next;
      return analyzeImage(image);
    },
    convert: (options) => convertImage(image, options),
    pdf: (args) => buildPatternPdf(args).output('arraybuffer'),
  };
}

export function serveAsWorker() {
  const tasks = createTasks();
  self.onmessage = ({ data: { id, task, arg } }) => {
    try {
      self.postMessage({ id, value: task === 'hello' ? true : tasks[task](arg) });
    } catch (error) {
      self.postMessage({ id, error: String(error?.message || error) });
    }
  };
}

const START_TIMEOUT = 4000;

/** `source` is the text of the page's own script, which doubles as the worker. */
export function createEngine(source) {
  const waiting = new Map();
  let nextId = 1;
  let worker = null;
  let local = null;
  let image = null;

  const runLocally = ({ task, arg, resolve, reject }) => setTimeout(() => {
    try {
      resolve(local[task](arg));
    } catch (error) {
      reject(error);
    }
  });
  const goLocal = () => {
    if (local) return;
    worker?.terminate();
    local = createTasks();
    const jobs = [...waiting.values()];
    waiting.clear();
    if (image && !jobs.some((j) => j.task === 'image')) local.image(image);
    for (const job of jobs) if (job.task !== 'hello') runLocally(job);
  };
  const call = (task, arg) => new Promise((resolve, reject) => {
    const job = { task, arg, resolve, reject };
    if (local) return runLocally(job);
    const id = nextId++;
    waiting.set(id, job);
    worker.postMessage({ id, task, arg });
  });

  try {
    if (!source) throw new Error('no worker source');
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    worker = new Worker(url);
    worker.onerror = (event) => {
      event.preventDefault?.();
      goLocal();
    };
    worker.onmessage = ({ data: { id, value, error } }) => {
      const job = waiting.get(id);
      if (!job) return;
      waiting.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(value);
    };
    const timer = setTimeout(goLocal, START_TIMEOUT);
    call('hello').then(() => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    });
  } catch {
    goLocal();
  }

  return {
    setImage(next) {
      image = next;
      return call('image', next);
    },
    convert: (options) => call('convert', options),
    pdf: (args) => call('pdf', args),
  };
}
