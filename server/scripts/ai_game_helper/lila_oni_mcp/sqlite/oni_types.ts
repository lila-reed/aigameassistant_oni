/** ONI 信道历史中持久化的消息。 */
export interface ChannelMessage {
  /** 原始消息时间。 */
  utc?: string;
  /** 消息编号。 */
  id: string;
  /** 消息文本。 */
  text: string;
  /** 旧版来源标记。 */
  source?: string;
  /** 持久化的对话信道。 */
  channel?: 'player-ai' | 'player-dev' | 'ai-dev' | 'group' | 'dispatch';
  /** 消息发送者角色。 */
  sender?: 'player' | 'assistant' | 'developer';
  /** 关联任务编号。 */
  taskId?: string;
  /** 消息类别。 */
  kind?: 'assignment' | 'report' | 'feedback' | 'chat';
}
