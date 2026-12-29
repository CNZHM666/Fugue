module.exports = {
  outDir:
    process.env.FUGUE_BUILD_OUT ||
    require('node:path').join('node_modules', '.cache', 'fugue-package'),
  packagerConfig: {
    name: 'Fugue',
    executableName: 'Fugue',
    icon: 'desktop/fugue',
    electronZipDir: process.env.FUGUE_ELECTRON_ZIP_DIR,
    asar: false,
    afterCopy: [function buildUpdater(buildPath,version,platform,arch,done) {
      if (platform !== 'win32') return done()
      const path = require('node:path')
      const compiler = path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
      require('node:child_process').execFileSync(compiler,[
        '/nologo','/target:winexe','/optimize+',
        '/reference:System.IO.Compression.dll','/reference:System.IO.Compression.FileSystem.dll',
        '/out:'+path.join(buildPath,'desktop','FugueUpdate.exe'),
        path.join(__dirname,'scripts','FugueUpdate.cs')
      ],{windowsHide:true})
      done()
    }],
    ignore: [
      // Use the account's installed Claude CLI. Ship only the SDK library.
      /^\/node_modules\/@anthropic-ai\/claude-agent-sdk-(?:win32|linux|darwin)-/,
      /^\/(?!desktop(?:\/|$)|web(?:\/|$)|lib(?:\/|$)|node_modules(?:\/|$)|server\.mjs$|package\.json$).+/,
      /^\/node_modules\/\.cache(?:\/|$)/,
      /^\/(?:\.git|\.github|\.agent-runs|\.fugue-checks|out|scripts|test|benchmarks)(?:\/|$)/,
      /^\/forge\.config\.cjs$/,
    ],
  },
  // Windows distributions of node-pty include Node-API binaries and ConPTY helpers.
  rebuildConfig:
    process.platform === 'win32' ? { ignoreModules: ['node-pty'] } : {},
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      platforms: ['win32'],
      config: {
        name: 'Fugue',
        setupExe: 'Fugue-Setup.exe',
        setupIcon: 'desktop/fugue.ico',
        // Squirrel's default root file list omits the Chromium notices and Electron version.
        additionalFiles: ['LICENSES.chromium.html', 'version'].map(src => ({ src, target: 'lib\\net45\\' + src })),
        iconUrl:
          process.env.FUGUE_ICON_URL ||
          'https://raw.githubusercontent.com/CNZHM666/Fugue/main/desktop/fugue.ico',
      },
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin', 'linux'],
    },
    {
      name: '@electron-forge/maker-deb',
      platforms: ['linux'],
      config: {
        options: {
          name: 'fugue',
          bin: 'Fugue',
          productName: 'Fugue',
          genericName: 'Multi-Agent Workbench',
          description: '本地优先的多 Agent 任务编排工作台',
          homepage: 'https://github.com/CNZHM666/Fugue',
          icon: 'desktop/fugue.png',
          categories: ['Development', 'Utility'],
        },
      },
    },
  ],
}
