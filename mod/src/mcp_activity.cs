using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>只保留当前游戏会话的操作摘要。任务进度和操作历史分离。</summary>
    internal sealed class McpActivity
    {
        /// <summary>瞬时调用在左上角的可读时间，不受模拟速度或暂停影响。</summary>
        private const int DISPLAY_SECONDS = 4;
        /// <summary>限制单条参数和错误的显示长度。</summary>
        private const int MAX_DETAIL = 240;
        /// <summary>上次操作后经过的实际时间。</summary>
        private readonly Stopwatch elapsed = new Stopwatch();
        /// <summary>仅保存显示文本，避免把查询数据和游戏对象留在内存中。</summary>
        internal readonly List<Entry> entries = new List<Entry>();

        /// <summary>玩家可见的一次操作。</summary>
        internal sealed class Entry
        {
            /// <summary>本地执行时间。</summary>
            internal string time;
            /// <summary>动作名称。</summary>
            internal string title;
            /// <summary>目标、参数或失败原因。</summary>
            internal string detail;
            /// <summary>接口有无报错。</summary>
            internal bool failed;
        }

        /// <summary>动作名来自 GameApi 及 OrderActions。</summary>
        private static readonly Dictionary<string, string> names = new Dictionary<string, string> {
            ["dss_edit"]="定制候选属性", ["manual_delivery"]="调整人工运送",
            ["suit_request"]="调整气压服运送", ["printing_open"]="打开打印舱", ["printing_close"]="关闭打印舱",
            ["uproot_wild"]="标记铲除野生植物",
            ["generator_setting"]="调整发电机电量阈值",
            ["bottle_emptier_setting"]="调整空瓶器取水许可",
            ["suit_marker_setting"]="调整气压服检查站通行条件",
            ["printing_accept"]="招募复制人", ["capture"]="标记捕捉哈奇", ["cancel_capture"]="取消捕捉哈奇",
            ["attack"]="标记攻击哈奇", ["cancel_attack"]="取消攻击哈奇",
            ["sandbox_paint"]="沙盒绘制", ["sandbox_heat"]="沙盒调温", ["sandbox_flood"]="沙盒填充",
            ["sandbox_sprinkle"]="沙盒喷洒", ["sandbox_destroy"]="沙盒擦除", ["sandbox_clear"]="沙盒清理地面",
            ["sandbox_debris"]="沙盒投放资源", ["sandbox_reveal"]="沙盒揭示地图", ["sandbox_story"]="沙盒放置故事",
            ["sandbox_apply_valve_flow"]="沙盒应用普通阀限流", ["sandbox_unentomb_geyser"]="沙盒挖开喷口",
            ["sandbox_build"]="沙盒瞬建", ["sandbox_remove"]="沙盒移除建筑", ["sandbox_connect"]="沙盒调整线路",
            ["sandbox_spawn_entity"]="沙盒生成实体", ["sandbox_adjust_stress"]="沙盒调整压力", ["sandbox_remove_critter"]="沙盒管理动物",
            ["plant"]="安排播种", ["uproot"]="安排拔除作物", ["compost_food"]="标记带菌食物堆肥", ["connect"]="调整已建线路",
            ["rename"]="复制人改名", ["schedule"]="调整作息", ["schedule_plan"]="规划全套班次", ["work_priority"]="分配工作",
            ["dig_area"]="区域挖掘", ["build_line"]="连续建造", ["pause"]="暂停游戏", ["resume"]="继续游戏", ["save"]="保存游戏", ["speed"]="调整速度",
            ["camera"]="移动镜头", ["select"]="选择对象", ["deselect"]="取消选择", ["overlay"]="切换视图",
            ["dig"]="标记挖掘", ["cancel_dig"]="取消挖掘", ["deconstruct"]="标记拆除",
            ["cancel_deconstruct"]="取消拆除", ["build"]="安排建造", ["cancel_build"]="取消建造",
            ["move_duplicant"]="移动复制人", ["priority"]="调整优先级", ["building_enabled"]="切换建筑状态",
            ["harvest"]="标记收获", ["auto_harvest"]="设置自动收获", ["sweep"]="标记清扫",
            ["cancel_sweep"]="取消清扫", ["research_target"]="设置研究目标", ["clear_research"]="清空研究队列"
        };

        /// <summary>视图名对应游戏视图栏。</summary>
        private static readonly Dictionary<string, string> views = new Dictionary<string, string> {
            ["none"]="普通", ["oxygen"]="氧气", ["power"]="电力", ["temperature"]="温度",
            ["light"]="光照", ["decor"]="装饰", ["disease"]="病菌", ["rooms"]="房间",
            ["gas"]="气体管道", ["liquid"]="液体管道", ["automation"]="自动化",
            ["shipping"]="运输", ["priorities"]="优先级", ["crop"]="作物"
        };

        /// <summary>给玩家显示参数的中文含义。目标标识与坐标沿用原值，方便核对。</summary>
        private static readonly Dictionary<string, string> labels = new Dictionary<string, string> {
            ["element"]="元素", ["massKg"]="质量(kg)", ["temperatureK"]="温度(K)", ["width"]="宽", ["height"]="高", ["name"]="新名字", ["offset"]="错峰小时", ["categories"]="工作类别",
            ["recreationBlocks"]="休闲时段数", ["sleepBlocks"]="睡眠时段数",
            ["x"]="X", ["y"]="Y", ["world"]="世界", ["priority"]="优先级", ["zoom"]="缩放",
            ["layer"]="图层", ["enabled"]="启用", ["level"]="速度档位", ["mode"]="视图",
            ["duplicantId"]="复制人", ["id"]="目标", ["techId"]="科技", ["prefab"]="建筑", ["materials"]="材料"
        };

        /// <summary>纯文本参数，禁用游戏富文本标记。</summary>
        private static string Describe(JProperty field)
        {
            string key = labels.TryGetValue(field.Name, out string label) ? label : field.Name;
            var value = field.Value;
            if (value.Type == JTokenType.Boolean) return key + " " + ((bool)value ? "是" : "否");
            return key + " " + (value.Type == JTokenType.String ? (string)value : value.ToString(Newtonsoft.Json.Formatting.None));
        }

        /// <summary>真实尝试过的操作才入列。跳过未执行的批次尾部与重复回执。</summary>
        internal void Executed(string action, JObject args, string error = null)
        {
            if (!names.TryGetValue(action ?? "", out var title)) title = "未知操作";
            string detail = args == null ? "" : string.Join("  ", args.Properties().Select(Describe));
            if (action == "overlay" && views.TryGetValue(args?["mode"]?.ToString() ?? "", out var view))
            {
                title = "切换视图 · " + view;
                detail = "";
            }
            Record(title, detail, error);
        }

        /// <summary>只替换实时状态，不调度任何延迟展示。</summary>
        internal void Record(string title, string detail = "", string error = null)
        {
            string text = (error == null ? "" : error + "  ") + detail;
            entries.Add(new Entry { title = title, time = System.DateTime.Now.ToString("HH:mm:ss"),
                failed = error != null, detail = text.Length <= MAX_DETAIL ? text : text.Substring(0, MAX_DETAIL) + "…" });
            elapsed.Restart();
        }

        /// <summary>宿主每五秒续期，意外退出后不永久占据状态栏。</summary>
        private readonly Stopwatch heartbeat = new Stopwatch();
        private const int LEASE_SECONDS = 20;
        private string taskId;
        private string progress;
        /// <summary>供本地模式切换额外拦截仍在状态栏显示的助手任务。</summary>
        internal bool TaskActive => heartbeat.IsRunning && heartbeat.Elapsed.TotalSeconds < LEASE_SECONDS;

        /// <summary>仅开始可以取得状态栏，迟到的更新和结束不能覆盖新任务。</summary>
        internal JObject Progress(JObject args)
        {
            string id = McpInput.Text(args, "id");
            string phase = McpInput.Text(args, "phase");
            if (phase == "end")
            {
                McpInput.Only(args, "id", "phase");
                if (taskId == id)
                {
                    taskId = progress = null;
                    heartbeat.Reset();
                    elapsed.Reset();
                }
            }
            else
            {
                McpInput.Only(args, "id", "phase", "text");
                string text = McpInput.Text(args, "text");
                if ((phase != "start" && phase != "update") || text.Length > 48 ||
                    text.Any(c => char.IsControl(c) || c == '<' || c == '>'))
                    throw new ArgumentException("Expected task phase and short plain text");
                if (phase == "start" || id == taskId)
                {
                    taskId = id;
                    progress = text;
                    heartbeat.Restart();
                }
            }
            return new JObject { ["active"] = taskId == id };
        }

        /// <summary>任务优先，独立工具调用保留瞬时反馈。</summary>
        internal string Status(bool connected)
        {
            if (heartbeat.IsRunning && heartbeat.Elapsed.TotalSeconds < LEASE_SECONDS) return "AI助理 · " + progress;
            if (elapsed.IsRunning && elapsed.Elapsed.TotalSeconds < DISPLAY_SECONDS)
            {
                var last = entries[entries.Count - 1];
                return "AI助理 · " + last.title + (last.failed ? "失败" : "");
            }
            return connected ? "AI助理正在待命" : "AI助理尚未连接";
        }

        /// <summary>退出存档时丢弃全部历史。</summary>
        internal void Clear()
        {
            taskId = progress = null;
            heartbeat.Reset();
            entries.Clear();
            elapsed.Reset();
        }
    }
}
