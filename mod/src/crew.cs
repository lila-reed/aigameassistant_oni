using System;
using System.Collections.Generic;
using System.Linq;
using Database;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>复制人身份、个人任务优先级与作息管理。</summary>
    internal static class Crew
    {
        /// <summary>记录轮转基准，防止重试叠加时差。</summary>
        private const string SCHEDULE_PREFIX = "[MCP crew:";

        /// <summary>列出复制人及可用于排班的技能兴趣证据、完整日程和个人任务优先级。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group");
            var items = new JArray();
            foreach (var identity in Components.LiveMinionIdentities)
            {
                if (identity == null) continue;
                var go = identity.gameObject;
                var consumer = go.GetComponent<ChoreConsumer>();
                var schedulable = go.GetComponent<Schedulable>();
                var schedule = schedulable == null ? null : schedulable.GetSchedule();
                var skills = new JArray();
                var resume = go.GetComponent<MinionResume>();
                if (resume != null)
                    foreach (var pair in resume.AptitudeBySkillGroup.Where(p => p.Value > 0).OrderByDescending(p => p.Value))
                    {
                        var skillGroup = Db.Get().SkillGroups.resources.FirstOrDefault(g => g.IdHash == pair.Key);
                        if (skillGroup != null) skills.Add(new JObject { ["id"] = skillGroup.Id, ["name"] = skillGroup.Name, ["aptitude"] = pair.Value });
                    }
                var attributes = new JObject();
                if (consumer != null)
                    foreach (var group in Db.Get().ChoreGroups.resources.Where(g => g != null && g.attribute != null).GroupBy(g => g.attribute.Id).Select(g => g.First()))
                    {
                        int level = consumer.GetAssociatedSkillLevel(group);
                        if (level > 0) attributes[group.attribute.Id] = level;
                    }
                var priorities = new JObject();
                if (consumer != null)
                    foreach (var group in Db.Get().ChoreGroups.resources.Where(g => g != null && g.userPrioritizable && g.choreTypes != null && g.choreTypes.Count > 0))
                    {
                        priorities[group.Id] = consumer.GetPersonalPriority(group);
                    }
                var blocks = new JArray();
                if (schedule != null)
                    foreach (var block in schedule.GetBlocks()) blocks.Add(block.GroupId);
                var bed = identity.GetSoleOwner()?.GetAssignable(Db.Get().AssignableSlots.Bed);
                var sleep = go.GetSMI<SleepChoreMonitor.Instance>();
                items.Add(new JObject {
                    ["id"] = go.GetComponent<KPrefabID>()?.InstanceID ?? -1,
                    ["name"] = identity.GetProperName(), ["prefab"] = go.PrefabID().Name, ["skills"] = skills, ["attributes"] = attributes,
                    ["schedule"] = schedule == null ? (JToken)JValue.CreateNull() : new JObject { ["name"] = schedule.name, ["blocks"] = blocks },
                    ["workPriorities"] = priorities,
                    ["bedId"] = bed == null ? (int?)null : bed.GetComponent<KPrefabID>()?.InstanceID,
                    ["bedReachable"] = bed == null || sleep == null ? (bool?)null : sleep.IsBedReachable()
                });
            }
            return new JObject { ["total"] = items.Count, ["items"] = items };
        }

        /// <summary>执行经白名单约束的复制人管理操作，并返回游戏接口回读值。</summary>
        internal static JObject Execute(string action, JObject args)
        {
            switch (action)
            {
                case "rename":
                    McpInput.Only(args, "id", "name");
                    var identity = Find(McpInput.Int(args, "id", 0, int.MaxValue));
                    string name = McpInput.Text(args, "name").Trim();
                    if (name.Length == 0 || name.Length > 40 || name.Any(char.IsControl) || name.IndexOfAny(new[] { '<', '>' }) >= 0) throw new ArgumentException("name must be 1..40 printable characters without rich-text tags");
                    identity.SetName(name);
                    return new JObject { ["id"] = args["id"], ["name"] = identity.GetProperName() };
                case "work_priority": return SetWorkPriority(args);
                case "schedule": return SetSchedule(args);
                case "schedule_plan": return CrewSchedulePlan.Apply(args);
                default: throw new ArgumentException("Unknown crew action: " + action);
            }
        }

        /// <summary>按 KPrefabID 实例号查找存活复制人。</summary>
        private static MinionIdentity Find(int id)
        {
            foreach (var item in Components.LiveMinionIdentities)
                if (item != null && item.GetComponent<KPrefabID>()?.InstanceID == id) return item;
            throw new ArgumentException("Duplicant not found: " + id);
        }

        /// <summary>给一名复制人一次设置多个允许的任务类别，优先级范围为游戏原生 0..5。</summary>
        private static JObject SetWorkPriority(JObject args)
        {
            McpInput.Only(args, "id", "categories", "priority");
            var item = Find(McpInput.Int(args, "id", 0, int.MaxValue));
            int value = McpInput.Int(args, "priority", 0, 5);
            var categories = args["categories"] as JArray;
            var available = Db.Get().ChoreGroups.resources.Where(g => g != null && g.userPrioritizable && g.choreTypes != null && g.choreTypes.Count > 0).ToDictionary(g => g.Id, StringComparer.Ordinal);
            if (categories == null || categories.Count < 1 || categories.Count > available.Count) throw new ArgumentException("categories must list 1.." + available.Count + " available chore group ids");
            var selected = new List<ChoreGroup>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var token in categories)
            {
                if (token.Type != JTokenType.String) throw new ArgumentException("categories must contain chore group ids");
                string category = (string)token;
                if (!seen.Add(category)) throw new ArgumentException("Duplicate chore group: " + category);
                if (!available.TryGetValue(category, out var group)) throw new ArgumentException("Unavailable or non-user-prioritizable chore group: " + category);
                selected.Add(group);
            }
            var consumer = item.GetComponent<ChoreConsumer>();
            if (consumer == null) throw new InvalidOperationException("Duplicant task priorities unavailable");
            var result = new JObject();
            foreach (var group in selected)
            {
                consumer.SetPersonalPriority(group, value);
                result[group.Id] = consumer.GetPersonalPriority(group);
            }
            return new JObject { ["id"] = item.GetComponent<KPrefabID>().InstanceID, ["workPriorities"] = result };
        }

        /// <summary>将原日程轮转指定小时，可按标准日程扩展休闲和睡眠，并基于原始表复制。</summary>
        private static JObject SetSchedule(JObject args)
        {
            McpInput.Only(args, "id", "offset", "recreationBlocks", "sleepBlocks");
            var item = Find(McpInput.Int(args, "id", 0, int.MaxValue));
            int offset = McpInput.Int(args, "offset", 0, 23);
            bool extended = args.Property("recreationBlocks") != null || args.Property("sleepBlocks") != null;
            int recreationBlocks = args.Property("recreationBlocks") == null ? 2 : McpInput.Int(args, "recreationBlocks", 2, 8);
            int sleepBlocks = args.Property("sleepBlocks") == null ? 3 : McpInput.Int(args, "sleepBlocks", 3, 8);
            var schedulable = item.GetComponent<Schedulable>();
            var source = schedulable == null ? null : schedulable.GetSchedule();
            if (source == null || source.GetBlocks().Count < 24 || source.GetBlocks().Count % 24 != 0) throw new InvalidOperationException("Duplicant schedule unavailable");
            // 已由本工具轮转的日程回溯到命名记录的原始日程，避免重复设置时累加偏移。
            if (source.name.StartsWith(SCHEDULE_PREFIX, StringComparison.Ordinal))
            {
                string sourceSignature;
                if (!CrewScheduleLayout.TryTaggedOrigin(source.name, SCHEDULE_PREFIX, out sourceSignature))
                    throw new InvalidOperationException("Managed schedule metadata is invalid; refusing cumulative rotation");
                var original = ScheduleManager.Instance.GetSchedules().FirstOrDefault(s => s != source &&
                    s.GetBlocks().Count == source.GetBlocks().Count && Signature(s) == sourceSignature);
                if (original == null) throw new InvalidOperationException("Original schedule is unavailable; refusing cumulative rotation");
                source = original;
            }
            var originalGroups = source.GetBlocks().Select(block => block.GroupId).ToArray();
            var rotated = extended
                ? CrewScheduleLayout.ExpandAndRotate(originalGroups, offset, recreationBlocks, sleepBlocks)
                : originalGroups.Select((_, i) => originalGroups[(i / 24) * 24 + ((i % 24 - offset + 24) % 24)]).ToArray();
            var manager = ScheduleManager.Instance;
            string originalSignature = Signature(source);
            var target = manager.GetSchedules().FirstOrDefault(s => (!extended || s != source) && s.GetBlocks().Count == rotated.Length &&
                s.GetBlocks().Select(b => b.GroupId).SequenceEqual(rotated));
            if (target == null)
            {
                target = manager.DuplicateSchedule(source);
                for (int i = 0; i < rotated.Length; i++) target.SetBlockGroup(i, Db.Get().ScheduleGroups.Get(rotated[i]));
                target.name = SCHEDULE_PREFIX + originalSignature + ":" + offset.ToString("D2") +
                    (extended ? ":R" + recreationBlocks.ToString("D1") + ":S" + sleepBlocks.ToString("D1") : "") + "]";
            }
            // Schedule.Assign 只会增加成员，旧表未移除时 GetSchedule 仍返回旧表。
            target.Assign(schedulable);
            foreach (var other in manager.GetSchedules().ToArray())
                if (other != target && other.IsAssigned(schedulable)) other.Unassign(schedulable);
            var actual = schedulable.GetSchedule();
            if (actual != target || !actual.GetBlocks().Select(b => b.GroupId).SequenceEqual(rotated))
                throw new InvalidOperationException("Schedule assignment did not persist");
            schedulable.OnScheduleBlocksChanged(actual);
            return new JObject { ["id"] = item.GetComponent<KPrefabID>().InstanceID, ["schedule"] = new JObject { ["name"] = actual.name, ["blocks"] = new JArray(actual.GetBlocks().Select(b => b.GroupId)) } };
        }

        /// <summary>生成稳定的原始日程签名，不把玩家可编辑名称写入 UI 名称。</summary>
        private static string Signature(Schedule schedule)
        {
            unchecked
            {
                uint hash = 2166136261;
                foreach (var block in schedule.GetBlocks())
                    foreach (char c in block.GroupId) { hash ^= c; hash *= 16777619; }
                return hash.ToString("X8");
            }
        }
    }
}
