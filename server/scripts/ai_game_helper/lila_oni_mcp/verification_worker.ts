import type { OniMemoryStore, VerificationRow } from './sqlite/oni_memory_store.js';
import { MemoryShelf, type Scope, type PublishedDocuments } from './memory_store.js';
import { fingerprint, readCheck, sameConditions, saveCheck } from './verification.js';
import { evaluateProbe, probeQuery, settings, PLAN } from './verification_rules.js';
import type { OniTransport } from './transport.js';
import { TIMELINE } from './timeline.js';

type Game = Pick<OniTransport, 'memoryContext' | 'call'> & Partial<Pick<OniTransport, 'training'>>;

/** 后台只对当前存档做白名单查询，不主动推进模拟，不唤醒付费模型。 */
export class VerificationWorker {
  /** 轮转起点，避免长期未满足的条件饿死其他计划。 */
  private cursor = 0;
  /** 单次执行保护，停机时等待进行中的查询。 */
  private active?: Promise<void>;
  constructor(
    private readonly db: OniMemoryStore,
    private readonly library: PublishedDocuments,
    private readonly game: Game,
  ) {}
  /** 同一时间只执行一批。 */
  tick() {
    return (this.active ??= this.poll().finally(() => {
      this.active = undefined;
    }));
  }
  /** 正常停机时不会重放游戏命令。 */
  async drain() {
    await this.active;
  }
  /** 没有待办时不连接 MOD。 */
  private async poll() {
    const pending = this.db.pendingVerifications().filter((row) => {
      const check = readCheck(row);
      return check.state === 'waiting' || (check.state === 'review' && check.signal);
    });
    if (!pending.length) return;
    const context = await this.game.memoryContext().catch(() => undefined);
    if (!context?.saveId || !context.timeline) return;
    const rows = pending.filter((item) => item.saveId === context.saveId);
    const count = Math.min(rows.length, settings.maxPerPoll);
    for (let i = 0; i < count; i++) {
      const row = rows[this.cursor++ % rows.length];
      const fresh = this.db.verifications(row.owner, row.saveId, row.memoryId).find((item) => item.id === row.id);
      if (!fresh?.pending || fresh.payload !== row.payload) continue;
      await this.inspect(row, { ...context, owner: row.owner }, context.trainingFeedback);
    }
  }
  /** 读取后再次比较版本和当前会话，不能把旧世界观测提交到新世界。 */
  private async inspect(row: VerificationRow, scope: Scope, training: boolean) {
    const check = readCheck(row);
    const now = scope.timeline!;
    if (!sameConditions(check, scope)) return;
    if (now.timeSeconds < check.latest.timeSeconds - 1 || now.cycle < check.latest.cycle) {
      check.state = 'held';
      saveCheck(this.db, row, check, '检测到回档，暂停自动验收，请重新核实或更换计划');
      return;
    }
    const card = this.library.cards.get(row.memoryId);
    if (!card || card.archived || fingerprint(card) !== check.fingerprint) {
      check.state = 'cancelled';
      saveCheck(this.db, row, check, '知识内容已经失效');
      return;
    }
    const parsed = PLAN.safeParse(check.plan);
    if (!parsed.success) {
      check.state = 'held';
      saveCheck(this.db, row, check, '当前规则已不支持此目标');
      return;
    }
    const plan = parsed.data;
    const due = now.cycle >= check.origin.cycle + plan.afterCycles;
    const signal = check.signal;
    const trigger = signal ?? (plan.afterCycles ? '周期到期' : '现场条件');
    const probe = plan.probe && settings.events.probe ? probeQuery(plan, now.world) : undefined;
    const scheduled = due && (plan.afterCycles ? settings.events.cycle : !!probe);
    if (!signal && (!scheduled || check.state === 'review')) {
      if (now.cycle !== check.latest.cycle) {
        check.latest = now;
        saveCheck(this.db, row, check);
      }
      return;
    }
    check.signal = undefined;
    check.latest = now;
    let notice = '';
    if (!probe) {
      if (due) check.state = 'review';
      notice = trigger + '，需要现场复核';
      saveCheck(this.db, row, check, notice);
    } else {
      const result = await this.game
        .call('oni_query', { queries: [{ group: 'difficulty' }, { group: 'status' }, probe] })
        .catch(() => undefined);
      if (!result) return;
      if (!result.ok) {
        const live = await this.game.memoryContext().catch(() => undefined);
        const current = this.db.verifications(row.owner, row.saveId, row.memoryId).find((item) => item.id === row.id);
        if (live?.session === scope.session && current?.payload === row.payload && current.pending) {
          check.state = 'review';
          saveCheck(this.db, row, check, 'MOD 未能读取目标，请核对位置和设备');
        }
        return;
      }
      const data = (result.data as { results?: Array<{ group?: string; data?: Record<string, unknown> }> })?.results;
      const [identity, status, sample] = data?.map((item) => item.data) ?? [];
      if (
        identity?.session !== scope.session ||
        identity.saveId !== row.saveId ||
        status?.activeWorld !== now.world ||
        data?.[2]?.group !== probe.group
      )
        return;
      const live = TIMELINE.safeParse({
        cycle: status.cycle,
        timeSeconds: status.timeSeconds,
        world: status.activeWorld,
      });
      if (!live.success || live.data.timeSeconds < now.timeSeconds - 1) return;
      // 等待 MOD 期间可能有手动操作或其他任务完成了复核。
      const current = this.db.verifications(row.owner, row.saveId, row.memoryId).find((item) => item.id === row.id);
      if (!current?.pending || current.payload !== row.payload || this.library.cards.get(row.memoryId) !== card) return;
      check.latest = scope.timeline = live.data;
      const target =
        plan.probe!.kind === 'cell' ? (sample?.items as Record<string, unknown>[] | undefined)?.[0] : sample;
      const locationOk = target?.world === now.world && target?.x === plan.probe!.x && target?.y === plan.probe!.y;
      const { matched, actual } = evaluateProbe(plan, locationOk ? sample : undefined);
      const evidence = trigger + ' · ' + plan.probe!.field + ' 实测 ' + (actual ?? '未知');
      if (!due || matched === null || (!matched && plan.afterCycles === 0)) {
        // 零周期表示等待事件出现。未出现不是反例，缺失字段也不能用作反例。
        if (matched === null && due && plan.afterCycles > 0) check.state = 'review';
        if (signal || check.state === 'review') notice = evidence + '，尚未判定';
        if (notice || now.cycle !== readCheck(row).latest.cycle) saveCheck(this.db, row, check, notice || undefined);
      } else {
        const shelf = new MemoryShelf(scope, this.library, this.db, check.taskId, '规则验收');
        if (shelf.get(card.id) !== card) return;
        const verdict = matched ? 'success' : 'failure';
        notice = evidence + (matched ? '，验收通过' : '，验收未通过');
        shelf.commit(card, card, false, undefined, {
          actor: 'verification',
          verificationId: row.id,
          verdict,
          reason: notice,
          report: plan.goal,
          evidence: [JSON.stringify({ probe: plan.probe, actual, at: live.data })],
        });
      }
    }
    if (notice && training && this.game.training)
      await this.game
        .training({
          session: scope.session,
          text: ('「' + card.title + '」' + notice).replace(/[<>\x00-\x1f]/g, ' ').slice(0, 220),
        })
        .catch(() => undefined);
  }
}
