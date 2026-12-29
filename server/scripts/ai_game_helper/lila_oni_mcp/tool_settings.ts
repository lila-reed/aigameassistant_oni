import { z } from 'zod';

export const TOOL_SETTINGS = z.strictObject({
  knowledge: z.boolean(),
  documents: z.boolean(),
  search: z.boolean(),
});
export type ToolSettings = z.infer<typeof TOOL_SETTINGS>;
export const DEFAULT_TOOLS: ToolSettings = {knowledge:true, documents:true, search:true};

export function toolRestrictions(settings: ToolSettings) {
  const disabled = [
    !settings.knowledge && 'oni_knowledge',
    !settings.documents && 'oni_documents、oni_reference',
    !settings.search && 'oni_search、oni_search_read',
  ].filter(Boolean);
  return disabled.length ? '玩家已关闭 '+disabled.join('、')+'。忽略要求调用这些工具的提示，不得声称已查阅。' : '';
}
