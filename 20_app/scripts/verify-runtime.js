const REQUIRED_NODE_MAJOR = 24;
const REQUIRED_NODE_MINOR = 24;
const REQUIRED_NODE_PATCH = 0;

const [major, minor, patch] = process.versions.node.split(".").map(Number);
const isSupported = major === REQUIRED_NODE_MAJOR && (
  minor > REQUIRED_NODE_MINOR || (minor === REQUIRED_NODE_MINOR && patch >= REQUIRED_NODE_PATCH)
);

if (!isSupported) {
  console.error([
    `CotaskaのビルドにはNode.js ${REQUIRED_NODE_MAJOR}.${REQUIRED_NODE_MINOR}.${REQUIRED_NODE_PATCH}以上の24系が必要です（現在: ${process.version}）。`,
    "20_app/.nvmrc または 20_app/setup/install/01_setup_nodejs.ps1 を使用してNode.jsを切り替えてください。",
  ].join("\n"));
  process.exit(1);
}

console.log(`Node.js ${process.version} / npm ${process.env.npm_config_user_agent?.split(" ")[0] || "unknown"}`);
