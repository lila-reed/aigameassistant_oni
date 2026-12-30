import { randomUUID } from 'node:crypto';
import { agentSettings } from '@aigameassistant/sdk/agents';
import { configuredSpeechProviders, speechService, type SpeechProvider, type SpeechService } from '@aigameassistant/sdk/speech';
import { z } from 'zod';
import { spokenParts } from './spoken_text.js';
import type { OniChannelStore } from './sqlite/oni_channel_store.js';

const SETTING='oni.speech';
const provider=z.enum(['elevenlabs','qwen']);
const identifier=z.string().trim().min(1).max(160).regex(/^[^\s\x00-\x1f\x7f/\\?#]+$/);
const selection=z.strictObject({provider,model:identifier,voice:identifier});
const config=selection.extend({enabled:z.boolean()});
export const SPEECH_CHANGE=z.discriminatedUnion('op',[
  selection.extend({op:z.literal('save'),enabled:z.boolean()}),
  selection.extend({op:z.literal('test'),text:z.string().trim().min(1).max(500)}),
  z.strictObject({op:z.literal('voices'),provider}),
  z.strictObject({op:z.literal('disable')}),
]);

/** 将服务商请求与游戏任务解耦。只有已经发给玩家的内容才进入语音队列。 */
export class OniSpeech {
  private settings=config.safeParse(agentSettings().read(SETTING)).data;
  private tail=Promise.resolve();
  private pending=0;
  private failed=false;
  private epoch=0;

  constructor(private readonly store:OniChannelStore,
    private readonly create:(id:SpeechProvider)=>SpeechService=id=>id==='elevenlabs'
      ?speechService(id,{client:{timeoutInSeconds:40,maxRetries:0}}):speechService(id)) {}

  get enabled(){return !!this.settings?.enabled;}

  options() {
    return {providers:configuredSpeechProviders(),settings:this.settings};
  }

  async change(change:z.infer<typeof SPEECH_CHANGE>) {
    if(change.op==='disable') {
      if(this.settings)this.save({...this.settings,enabled:false});
      return this.options();
    }
    const {provider}=change;
    if(!configuredSpeechProviders().some(item=>item.id===provider))throw Error('未配置服务商');
    if(change.op==='voices') {
      const voices=await this.create(provider).listVoices();
      return {voices:voices.map(({id,name})=>({id,name}))};
    }
    const {model,voice}=change;
    if(change.op==='test') {
      const data=await this.create(provider).synthesize({model,voice,text:change.text});
      if(!data.length)throw Error('没有音频');
      return {parts:[data.toString('base64')]};
    }
    this.save({provider,model,voice,enabled:change.enabled});
    return this.options();
  }

  private save(settings:z.infer<typeof config>) {
    agentSettings().save(SETTING,settings);
    this.settings=settings;
    this.failed=false;
    if(!settings.enabled)this.epoch++;
  }

  status(saveId:string|undefined,solo:boolean,after?:number) {
    return {enabled:this.enabled,pending:this.pending,failed:this.failed,
      ...(saveId?this.store.speechFeed(saveId,solo,after):{cursor:0,ready:[]})};
  }

  enqueue(saveId:string,channel:string,text:string,messageId?:string,ready?:(id:string)=>void) {
    const settings=this.settings;
    if(!settings?.enabled || !['player-ai','group','dispatch'].includes(channel))return;
    const id=randomUUID(),epoch=this.epoch;
    try {
      const chunks=spokenParts(text);
      if(!chunks.length || !this.store.reserveSpeech(id,saveId,channel,messageId))return;
      this.pending++;
      this.tail=this.tail.then(async()=>{
        const parts:string[]=[];
        let stored=false;
        try {
          if(epoch!==this.epoch)return;
          const service=this.create(settings.provider);
          for(const chunk of chunks) {
            if(epoch!==this.epoch)return;
            const data=await service.synthesize({model:settings.model,voice:settings.voice,text:chunk});
            if(!data.length)throw Error('没有音频');
            parts.push(data.toString('base64'));
          }
          this.store.finishSpeech(id,parts);
          stored=true;
          ready?.(id);
          this.failed=false;
        } finally {
          this.pending--;
          if(!stored)this.store.finishSpeech(id);
        }
      }).catch(()=>{this.failed=epoch===this.epoch;});
    } catch {
      this.failed=true;
      return;
    }
  }

  drain() {return this.tail;}
}
