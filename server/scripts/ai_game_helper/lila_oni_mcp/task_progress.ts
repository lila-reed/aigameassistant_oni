import { randomUUID } from 'node:crypto';
import type { OniTransport } from './transport.js';

const HEARTBEAT_MS = 5000;
const NAMES = new Map(
  Object.entries({
    ResearchCenter: '研究站',
    LiquidPumpingStation: '手压泵',
    Outhouse: '户外厕所',
    Ladder: '梯子',
    Tile: '砖块',
    Bed: '床',
    FarmTile: '土培砖',
    PlanterBox: '种植箱',
    Wire: '电线',
    Battery: '电池',
    ManualGenerator: '人力发电机',
    SandStone: '砂岩',
    Cuprite: '铜矿',
    Dirt: '泥土',
  }),
);
const ACTIONS = new Map(
  Object.entries({
    pause: '暂停游戏',
    resume: '继续游戏',
    speed: '调整速度',
    save: '保存游戏',
    camera: '移动视角',
    plant: '安排种植',
    connect: '连接线路',
    dig: '安排挖掘',
    dig_area: '安排挖掘',
    deconstruct: '安排拆除',
    research_target: '设置研究目标',
    rename: '修改名称',
    schedule: '调整作息',
    schedule_plan: '安排完整轮班表',
    work_priority: '调整工作优先级',
  }),
);
const METHODS = new Map(
  Object.entries({
    oni_draft: '正在核对本档任务草稿',
    oni_range: '正在核对地图区域',
    oni_plan: '正在规划选址、路线与资源',
    oni_commit: '正在复核并提交方案',
    oni_report: '正在整理待确认的知识草稿',
    oni_script_submit: '正在核验脚本',
    oni_script_run: '正在计算方案',
    oni_send_message: '正在回复玩家',
    oni_alert: '正在提醒玩家',
    oni_blueprint: '正在核对蓝图',
    oni_reference: '正在查阅缺氧图鉴',
    oni_documents: '正在查阅文档库',
    oni_knowledge: '正在查阅存档和工作记忆',
    oni_history: '正在核对复盘记录',
    oni_record: '正在设置局部记录',
    oni_watch: '正在设置监测',
    oni_unwatch: '正在取消监测',
    oni_messages: '正在查看玩家消息',
  }),
);

/** 状态只展示短标识，不转发提示词、聊天或原始工具参数。 */
function label(id: unknown) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_]+$/.test(id)) return '目标';
  return NAMES.get(id) ?? id.slice(0, 30);
}

/** 只有推进并轮询工地时才报告等待，单纯下单不承诺完工。 */
export function activity(method: string, args: Record<string, unknown>) {
  if (method==='oni_reference' && args.op==='calculate') return '正在核算游戏参数';
  if (method === 'oni_work')
    return args.prefab ? '等待建造' + label(args.prefab) + '完成' : '等待收集' + label(args.material);
  if (method === 'oni_execute' && Array.isArray(args.actions)) {
    const build = args.actions.find((item) => ['build', 'build_line'].includes(item.action));
    if (build) return '正在下达建造指令 · ' + label(build.args?.prefab);
    return '正在' + (ACTIONS.get(args.actions[0]?.action) ?? '执行游戏操作');
  }
  return METHODS.get(method) ?? '正在查看殖民地数据';
}

/** 一个任务只占用一条状态，心跳和结束通知按顺序发送，旧版 MOD 不影响执行。 */
export class TaskProgress {
  /** 让 MOD 分辨迟到的旧任务通知。 */
  private readonly id = randomUUID();
  /** 最近一次报告的阶段。 */
  private text = '';
  /** 正在发送的通知。 */
  private pending = Promise.resolve();
  /** 模型长时间推理时维持显示。 */
  private timer?: NodeJS.Timeout;

  /** 仅由宿主持有状态通道。 */
  constructor(private readonly transport: Partial<Pick<OniTransport, 'taskStatus'>>) {}

  /** 串行发送，失败不改变实际工具的执行结果。 */
  private send(phase: 'start' | 'update' | 'end') {
    const text = this.text;
    this.pending = this.pending.then(() => this.transport.taskStatus?.(this.id, phase, text)).catch(() => {});
    return this.pending;
  }

  /** 存档检查通过后立即报告，后续无需模型主动调用。 */
  async start(text: string) {
    if (!this.transport.taskStatus) return;
    this.text = text;
    this.timer = setInterval(() => void this.send('update'), HEARTBEAT_MS);
    this.timer.unref();
    await this.send('start');
  }

  /** 相同阶段由心跳续期。 */
  async set(text: string) {
    if (!this.timer || this.text === text) return;
    this.text = text;
    await this.send('update');
  }

  /** 取消和错误同样收尾，使用独立于任务的超时。 */
  async end() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.send('end');
  }
}
