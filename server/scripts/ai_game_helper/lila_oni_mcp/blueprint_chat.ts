import { libraryBlueprint } from './blueprint_library.js';
import { parseBlueprint, type OniBlueprint } from './blueprint.js';

/** 管理页示例和工程引用共用同一份库内蓝图。 */
const SAMPLE = 'electrolyzer_open';
const MAX_REPLIES = 4;

/** The sample goes through the same validation as all incoming messages. */
export async function exampleSheet() {
  return libraryBlueprint(SAMPLE);
}

/** Immutable summary used for polling. Attachments themselves are fetched only on demand. */
function card(sheet: OniBlueprint, index: number) {
  return { index, title: sheet.notes.title, size: sheet.size, markers: sheet.markers.length };
}

/** Lifetime follows a single task in the bounded, owner-scoped history. */
export class BlueprintThread {
  /** Index 0 is reserved for the player's explicit attachment. */
  private readonly answers: OniBlueprint[] = [];
  /** 玩家共用同一身份，附件只在当前读档会话内有效。 */
  constructor(
    readonly session: string,
    readonly input?: OniBlueprint,
  ) {}

  /** Reject excess cards rather than overwriting a player's open preview. */
  present(sheet: OniBlueprint) {
    if (this.answers.length >= MAX_REPLIES) throw new RangeError('蓝图附件已满');
    this.answers.push(parseBlueprint(sheet));
  }

  /** Read a task-local attachment. No paths or session IDs are taken from model text. */
  get(index: number) {
    return index === 0 ? this.input : this.answers[index - 1];
  }

  /** Empty attachments never generate a clickable link. */
  cards() {
    return {
      input: this.input ? card(this.input, 0) : undefined,
      answers: this.answers.map((sheet, i) => card(sheet, i + 1)),
    };
  }
}
