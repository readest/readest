import { beforeAll, inject, type RunnerTestSuite } from 'vitest';

const testsIn = (suite: RunnerTestSuite): RunnerTestSuite['tasks'] =>
  suite.tasks.flatMap((task) => (task.type === 'suite' ? testsIn(task) : task));

// Leaves the tests of a file that every shard runs to the shard whose turn it is.
beforeAll(({}, file) => {
  const shared = inject('sharedFiles');
  if (!shared?.files.includes(file.file.filepath)) return;
  testsIn(file).forEach((test, i) => {
    if (i % shared.count !== shared.index - 1) test.mode = 'skip';
  });
});
