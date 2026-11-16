/// <reference path="./.sst/platform/config.d.ts" />
export default $config({
  app() {
    return {
      name: "ezzo-state-fixture",
      home: "local",
      providers: {
        random: { package: "@pulumi/random", version: "4.16.7" },
        command: { package: "@pulumi/command", version: "1.0.1" },
      },
    };
  },
  async run() {
    const suffix = new random.RandomString("FixtureSuffix", {
      length: 10,
      special: false,
    });
    const pet = new random.RandomPet("FixturePet", {
      length: 2,
    });
    const localCommand = new command.local.Command("FixtureCommand", {
      create: "printf fixture-command",
      update: "printf fixture-command-updated",
      delete: "printf fixture-command-removed",
      triggers: [suffix.result],
    });
    const link = new sst.Linkable("FixtureLink", {
      properties: {
        suffix: suffix.result,
        pet: pet.id,
        command: localCommand.stdout,
      },
    });
    if (process.env.FIXTURE_FAIL === "1") {
      new command.local.Command("FixtureFailingCommand", { create: "exit 23" });
    }
    return {
      suffix: suffix.result,
      pet: pet.id,
      command: localCommand.stdout,
      link: link.properties,
    };
  },
});
