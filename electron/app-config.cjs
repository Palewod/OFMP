const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('./storage.cjs');
function createAppConfig(directory) {
  const file = path.join(directory, 'configuration.json');
  let queue = Promise.resolve();
  const read = async () => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  };
  return {
    get: async (key) => {
      await queue;
      return (await read())[key];
    },
    set(key, value) {
      const work = queue.then(async () => {
        const data = await read();
        data[key] = value;
        await fs.mkdir(directory, { recursive: true });
        await atomicWrite(file, JSON.stringify(data, null, 2));
      });
      queue = work.catch(() => {});
      return work;
    },
    flush: () => queue,
  };
}
module.exports = { createAppConfig };
