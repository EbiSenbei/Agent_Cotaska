const { build } = require("../package.json");

module.exports = {
  ...build,
  appId: "com.cotaska.personal",
  productName: "Cotaska Personal",
  artifactName: "Cotaska-Personal-Setup-${version}-${os}-${arch}.${ext}",
  directories: { ...build.directories, output: "release/personal-installer" },
  extraMetadata: { cotaskaPersonalBuild: true },
  publish: [],
  win: { ...build.win, executableName: "Cotaska-Personal" },
  nsis: {
    include: null,
    oneClick: true,
    perMachine: false,
    packElevateHelper: false,
    differentialPackage: false,
    runAfterFinish: false,
    createDesktopShortcut: false,
    createStartMenuShortcut: true,
    shortcutName: "Cotaska Personal",
    uninstallDisplayName: "Cotaska Personal",
    deleteAppDataOnUninstall: false,
  },
};
