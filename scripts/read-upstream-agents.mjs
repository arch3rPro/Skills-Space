import { posix } from 'node:path';
import { runInNewContext } from 'node:vm';

// Evaluate only the pinned declarations against synthetic roots. No build host
// paths or installed agents are captured in the shipped registry.
export function readUpstreamAgents(code) {
  const start = code.indexOf('function getConfigHome(');
  const end = code.indexOf('function createAgentConfig(');
  if (start < 0 || end < start) throw Error('Review upstream Agent definitions.');
  const env = Object.fromEntries(['CLAUDE_CONFIG_DIR','CODEX_HOME','HERMES_HOME','AUTOHAND_HOME','GROK_HOME','REASONIX_HOME','VIBE_HOME','QWEN_HOME','SARVAM_HOME'].map(key =>
    [key, '/' + key.split('_')[0].toLowerCase() + 'Home']));
  const ctx = { home: '/home', cwd: '/cwd', configHome: '/configHome' };
  const paths = [];
  function describe(value) {
    const [, base, ...parts] = value.split('/');
    if (['Applications','etc'].includes(base)) return {base:'absolute',path:value};
    return {base,path:parts.join('/')};
  }
  const { specs, detect, globalDir } = runInNewContext(code.slice(start,end) +
    '\n({specs:AGENT_SPECS,detect:runDetect,globalDir:resolveGlobalSkillsDir})', {
    ...posix, homedir:()=>ctx.home, platform:()=> 'darwin', process:{env,cwd:()=>ctx.cwd},
    existsSync(value) { paths.push(describe(value)); return false; },
  }, {timeout:1000});
  const result = Object.entries(specs).map(([id,spec]) => {
    const dir = globalDir(spec,ctx);
    const global = id === 'openclaw' ? {base:'openclaw',path:'skills'} : dir ? describe(dir) : {base:null,path:''};
    const legacyGlobal = (spec.legacyGlobalSkillsDirs ?? []).map(entry =>
      describe(typeof entry === 'string' ? posix.join(ctx.home,entry) : entry(ctx)));
    paths.length = 0;
    detect(spec,ctx);
    return { id, name:spec.displayName, projectPath:spec.skillsDir, globalBase:global.base, globalPath:global.path,
      legacyProject:spec.legacySkillsDirs ?? [], legacyGlobal,
      detectionPaths:[...paths], detectionDependency:id === 'eve' ? 'eve' : null,
      universalVisible:spec.showInUniversalList !== false,
      globalReadsCanonical:!!dir && spec.globalReadsCanonical !== false &&
        (spec.skillsDir === '.agents/skills' || spec.globalSkillsDir === '.agents/skills'),
      useCommand:spec.useCommand };
  });
  if (result.length !== 78) throw Error('Review upstream Agent coverage.');
  return result;
}
