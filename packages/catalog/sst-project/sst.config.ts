/// <reference path="./.sst/platform/config.d.ts" />

// Never deployed. See package.json.
export default $config({
  app() {
    return { name: "catalog-source", home: "aws" };
  },
  async run() {},
});
