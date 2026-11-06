// The fixture's command (app.json `commands`): run by Fixture.app's own
// Electron as Node through the bin script package.mjs writes.
console.log(`hello from the fixture command (node ${process.versions.node}): ${process.argv.slice(2).join(' ')}`);
