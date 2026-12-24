const { app } = require("electron");
const packageInfo = require("../../package.json");

const cotaskaPersonalBuild = packageInfo.cotaskaPersonalBuild === "true" || packageInfo.cotaskaPersonalBuild === true;
const forceClaudeBedrock = app.isPackaged && !cotaskaPersonalBuild;

module.exports = { cotaskaPersonalBuild, forceClaudeBedrock };
