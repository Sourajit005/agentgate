export default {
  cacheDir: '/tmp/agentgate-vite',
  test: {
    include: ['.agentgate/regression/*.test.mjs'],
    fileParallelism: false,
    maxWorkers: 1,
    passWithNoTests: false,
    testTimeout: 4000,
  },
};
