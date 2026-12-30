import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';

const get=name=>document.getElementById('speech-'+name);
const models={elevenlabs:['eleven_multilingual_v2','eleven_flash_v2_5','eleven_v3'],qwen:['qwen-audio-3.1-tts-flash']};

/** 首次同步只记录位置。自动朗读在音频上下文就绪后跨页面领取，手动重播独立读取。 */
export function setupSpeech(api) {
  const enabled=get('enabled'),provider=get('provider'),model=get('model'),voice=get('voice'),custom=get('custom');
  const options=get('options'),fields=get('fields'),note=get('note'),status=get('status');
  let saved,loading=false,saving=false,voicesFor,revision=0;
  let saveId,cursor,progress,context,source,playing=false,generation=0;
  const queue=[];
  function describe() {
    get('stop').hidden=!playing&&!queue.length;
    get('resume').hidden=!queue.length||context?.state==='running';
    status.classList.toggle('warn',!!progress?.failed);
    status.textContent=playing?'正在播放…':queue.length?'浏览器暂停了声音，点击允许播放。':
      progress?.failed?'合成失败，请检查语音设置和服务额度。':progress?.pending?'正在合成语音…':
      !provider.value&&!loading?'请在语音设置中配置供应商。':enabled.checked?'自动朗读新回复 · 本机共享':'关闭自动朗读后仍可重播历史录音。';
  }
  function unlock() {
    try {
      context??=new AudioContext();
      if(context.state!=='running') {
        describe();
        void context.resume().then(pump).catch(describe);
      }
      else void pump();
    } catch {status.textContent='浏览器不支持音频播放。';}
  }
  function stop() {
    generation++;
    queue.length=0;
    source?.stop();
    source=undefined;
    playing=false;
    describe();
  }
  async function pump() {
    if(playing||!queue.length||context?.state!=='running'){describe();return;}
    const token=generation;
    playing=true;
    const clip=queue.shift();
    describe();
    try {
      const {parts}=clip.autoId?await api(ONI_API.audio,{id:clip.autoId}):
        typeof clip==='string'?await api(ONI_API.audio+'?id='+encodeURIComponent(clip)):clip;
      for(const part of parts) {
        if(token!==generation)return;
        const bytes=Uint8Array.from(atob(part),c=>c.charCodeAt(0));
        const buffer=await context.decodeAudioData(bytes.buffer);
        if(token!==generation)return;
        source=context.createBufferSource();
        source.buffer=buffer;
        source.connect(context.destination);
        await new Promise(resolve=>{source.onended=resolve;source.start();});
      }
    } catch {
      if(token===generation) {
        status.textContent='录音加载或播放失败，请重新播放。';
        status.classList.add('warn');
        get('stop').hidden=true;
      }
    } finally {
      if(token===generation){
        source=undefined;
        playing=false;
        if(queue.length)void pump();
        else if(!status.classList.contains('warn'))describe();
      }
    }
  }
  function replay(clip) {
    stop();
    queue.push(clip);
    unlock();
  }
  get('resume').onclick=unlock;
  get('stop').onclick=stop;
  const activate=()=>{if((enabled.checked||queue.length)&&context?.state!=='running')unlock();};
  document.addEventListener('pointerdown',activate);
  document.addEventListener('keydown',activate);

  function selection(){
    const value={provider:provider.value,model:model.value.trim(),voice:voice.value||custom.value.trim()};
    if(voice.disabled||!value.provider||!value.model||!value.voice)throw Error('请选择供应商并填写模型 ID 和音色。');
    return value;
  }
  function show(open) {
    options.hidden=!open;
    get('toggle').setAttribute('aria-expanded',String(open));
    get('toggle').textContent=open?'收起设置 ▴':'语音设置 ▾';
  }
  async function voices() {
    const id=provider.value,token=++revision;
    const current=saved?.provider===id?saved:undefined;
    const choices=models[id]??[];
    model.value=current?.model??choices[0]??'';
    get('models').replaceChildren(...choices.map(value=>new Option(value,value)));
    custom.value=current?.voice??'';
    voicesFor=undefined;
    custom.hidden=true;
    voice.replaceChildren(new Option('正在获取音色…',''));
    voice.disabled=get('test').disabled=get('save').disabled=true;
    note.textContent='';
    let rows=[];
    try {
      rows=(await api(ONI_API.speech,{op:'voices',provider:id})).voices;
    } catch {if(token===revision)note.textContent='音色列表加载失败，可输入音色 ID 或刷新重试。';}
    if(token!==revision)return;
    voicesFor=id;
    voice.replaceChildren(...rows.map(item=>new Option(item.name+' · '+item.id,item.id)),new Option('自定义音色 ID',''));
    if(current)voice.value=rows.some(row=>row.id===current.voice)?current.voice:'';
    custom.hidden=!!voice.value;
    voice.disabled=get('test').disabled=get('save').disabled=false;
  }
  async function load() {
    if(loading||saving)return;
    loading=true;
    revision++;
    fields.disabled=true;
    voicesFor=undefined;
    try {
      const data=await api(ONI_API.speech);
      saved=data.settings;
      enabled.checked=!!saved?.enabled;
      provider.replaceChildren(...data.providers.map(item=>new Option(item.name,item.id)));
      if(data.providers.some(item=>item.id===saved?.provider))provider.value=saved.provider;
      fields.disabled=!provider.value;
      enabled.disabled=!provider.value&&!enabled.checked;
      note.textContent=provider.value?'':'请先在系统设置中添加语音合成密钥，再刷新列表。';
      if(!options.hidden&&provider.value)await voices();
    } catch {note.textContent='无法读取语音设置，请刷新重试。';}
    finally {loading=false;describe();}
  }
  async function save(on) {
    if(saving)return;
    const previous=!!saved?.enabled;
    saving=true;
    fields.disabled=enabled.disabled=true;
    try {
      const change=on===false?{op:'disable'}:{op:'save',enabled:on??enabled.checked,...selection()};
      saved=(await api(ONI_API.speech,change)).settings;
      enabled.checked=!!saved?.enabled;
      if(!enabled.checked)stop();
      note.textContent='设置已保存。';
    } catch(error) {
      enabled.checked=previous;
      show(true);
      note.textContent=error.message;
    } finally {
      fields.disabled=!provider.value;
      enabled.disabled=!provider.value&&!enabled.checked;
      saving=false;
      describe();
    }
  }
  get('toggle').onclick=()=>{
    show(options.hidden);
    if(!options.hidden&&!loading&&provider.value&&voicesFor!==provider.value)void voices();
  };
  get('refresh').onclick=load;
  provider.onchange=voices;
  voice.onchange=()=>{custom.hidden=!!voice.value;};
  get('save').onclick=()=>save();
  enabled.onchange=async()=>{
    if(!enabled.checked){stop();return save(false);}
    unlock();
    if(!voicesFor||voicesFor!==provider.value) {
      show(true);
      enabled.disabled=true;
      await voices();
    }
    await save(true);
  };
  get('test').onclick=async()=>{
    unlock();
    try {
      const text=get('sample').value.trim();
      if(!text)throw Error('请填写试听文字。');
      const request={op:'test',...selection(),text};
      get('test').disabled=true;
      note.textContent='正在生成示例语音…';
      const clip=await api(ONI_API.speech,request);
      replay(clip);
      note.textContent='试听已生成。更改配置后请保存设置。';
    } catch(error) {note.textContent=error.message;}
    finally {get('test').disabled=false;}
  };
  void load();
  return {
    replay,
    query:()=>saveId&&cursor!==undefined?'&'+new URLSearchParams({speechSave:saveId,speechAfter:String(cursor)}):'',
    pending:()=>!!progress?.pending,
    enabled:()=>enabled.checked,
    sync(next,data) {
      if(!data)return;
      if(saveId!==next){stop();saveId=next;cursor=undefined;}
      if(!saving&&!loading&&!enabled.disabled)enabled.checked=data.enabled;
      if(progress?.enabled&&!data.enabled)stop();
      progress=data;
      if(data.enabled&&cursor!==undefined&&data.cursor>cursor){
        for(const autoId of new Set(data.ready))queue.push({autoId});
      }
      cursor=Math.max(cursor??0,data.cursor);
      describe();
      if(queue.length)unlock();
    },
  };
}
