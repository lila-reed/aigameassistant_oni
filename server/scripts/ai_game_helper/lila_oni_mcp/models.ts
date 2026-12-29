import { createHash } from 'node:crypto';
import { getAgentManager, type RegisteredModelProfile, agentSettings, codexContextLimits, codexHome, isChatGptLoggedIn } from '@aigameassistant/sdk/agents';
import type { AgentRuntime } from '@aigameassistant/sdk';

/** 每次重建已分配的候选。订阅登录检查按账户合并，只接入明确开放给网站的账户。 */
async function profiles() {
  const manager = getAgentManager();
  const loggedIn = new Map<string, Promise<boolean>>();
  const choices = [];
  const legacy = agentSettings().read('legacy_model_ids') as Record<string, string>;
  for (const agent of agentSettings().list()) {
    for (const runtime of ['mastra', 'codex'] as const) {
      for (const candidate of manager.configuredCandidates([{ provider: agent.provider, model: agent.model }], runtime)) {
        const { subscription, provider, model, keyId } = candidate;
        if (subscription) {
          if (!loggedIn.has(subscription.id)) loggedIn.set(subscription.id, isChatGptLoggedIn(subscription.id));
          if (!await loggedIn.get(subscription.id)) continue;
        }
        const profile: Omit<RegisteredModelProfile, 'aiUserId'> = { runtime, provider, model, keyId };
        const signature = JSON.stringify(profile);
        const id = legacy[signature] ?? createHash('sha256').update(signature).digest('hex');
        const label = [agent.name === model ? undefined : agent.name, subscription?.name ?? provider, model, runtime].filter(Boolean).join(' · ');
        choices.push({ id, label: keyId ? label + ' · 密钥 #' + keyId : label, profile, account:subscription?.id });
      }
    }
  }
  return choices;
}

/** 保留实际请求模型，知识来源不从展示名称推断。 */
export async function listModels() {
  const models=await profiles();
  const limits=new Map<string,Map<string,number>>();
  for(const {account} of models){
    if(account && !limits.has(account))limits.set(account,await codexContextLimits(codexHome(account)));
  }
  return models.map(({ id, label, profile, account }) => ({
    id, label, requestModel:profile.model,
    ...((account||profile.keyId!==undefined) && {credentialType:account?'subscription':'api'}),
    ...(profile.runtime==='codex' && {codex:true,contextMax:account?limits.get(account)?.get(profile.model):undefined}),
  }));
}

/** 运行前复核候选，不信任浏览器提交的模型、地址或密钥。 */
export async function createRuntime(id: string):Promise<AgentRuntime & {contextMax?:number}> {
  const choice = (await profiles()).find(item => item.id === id);
  if (!choice) throw new Error('模型选项已失效或当前不可用');
  const runtime=getAgentManager().createConfiguredRuntime(choice.profile);
  if(!choice.account || !runtime.bindContext)return runtime;
  const limits=await codexContextLimits(codexHome(choice.account));
  return Object.assign(runtime,{contextMax:limits.get(choice.profile.model)});
}
