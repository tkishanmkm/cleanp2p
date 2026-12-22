const Module = require("node:module");
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveFilename(request, parent, isMain, options) {
  if (request === "server-only") {
    return require.resolve("./server-only-test-stub.cjs");
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};
