import {acpChannel,probeAcp} from './acp.mjs'

// Keep cursoragent as the persisted account ID. The two binaries speak different protocols.
export const grokBinary=file=>!!file&&/^grok(?:\.exe)?$/i.test(String(file).split(/[\\/]/).pop()||'')
export const unifiedVersion=text=>/^(?:grok(?:[- ](?:cli|build))?\s+)?v?2\.\d+\.\d+\b/i.test(text.trim())

export function grokChannel(options){
  return acpChannel({...options,protocol:options.agy?'antigravity':'grok'})
}

export const grokIdentity=config=>probeAcp(config,'grok',false)
export const grokModels=config=>probeAcp(config,'grok',true)
