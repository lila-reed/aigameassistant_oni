using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>通过游戏原生日程管理器维护完整轮班方案。</summary>
    internal static class CrewSchedulePlan
    {
        private const string LegacyPrefix = "[MCP crew:";

        private static int[] MemberIds(Schedule schedule)
        {
            return schedule.GetAssigned().Select(reference => reference == null ? null : reference.Get())
                .Where(member => member != null).Select(member => member.GetComponent<KPrefabID>()?.InstanceID ?? -1)
                .Where(id => id >= 0).OrderBy(id => id).ToArray();
        }

        // 未能解析的成员也禁止改写该日程。
        private static bool SafeToReuse(Schedule schedule, HashSet<int> selected)
        {
            return schedule.GetAssigned().All(reference => {
                var member = reference == null ? null : reference.Get();
                var id = member == null ? null : member.GetComponent<KPrefabID>();
                return id != null && selected.Contains(id.InstanceID);
            });
        }

        private static bool Matches(Schedule schedule, string[] blocks)
        {
            return schedule.GetBlocks().Select(b => b.GroupId).SequenceEqual(blocks);
        }

        /// <summary>先验证所有输入与目标，再通过原生接口写入并回读。</summary>
        internal static JObject Apply(JObject args)
        {
            McpInput.Only(args, "shifts", "prefix", "firstSleep", "sleepBlocks", "recreationBlocks", "assignments");
            int shifts = McpInput.Int(args, "shifts", 4, 8);
            int firstSleep = McpInput.Int(args, "firstSleep", 0, 23, 22);
            int sleep = McpInput.Int(args, "sleepBlocks", 2, 8, 2);
            int recreation = McpInput.Int(args, "recreationBlocks", 2, 8, 2);
            var blocks = CrewScheduleLayout.BuildPlan(shifts, firstSleep, sleep, recreation);
            string prefix = args["prefix"] == null ? "母星日程表" : McpInput.Text(args, "prefix").Trim();
            if (prefix.Length == 0 || prefix.Length > 35 || prefix.Any(char.IsControl) || prefix.IndexOfAny(new[] { '<', '>' }) >= 0)
                throw new ArgumentException("prefix must be 1..35 printable characters without rich-text tags");
            var assignments = McpInput.List(args, "assignments", 256);
            var selected = new HashSet<int>();
            var members = new List<System.Tuple<int, int, Schedulable>>();
            foreach (JObject assignment in assignments)
            {
                McpInput.Only(assignment, "id", "shift");
                int id = McpInput.Int(assignment, "id", 0, int.MaxValue);
                int shift = McpInput.Int(assignment, "shift", 1, shifts) - 1;
                if (!selected.Add(id)) throw new ArgumentException("Duplicate duplicant: " + id);
                var identity = Components.LiveMinionIdentities.FirstOrDefault(item => item != null && item.GetComponent<KPrefabID>()?.InstanceID == id);
                var member = identity == null ? null : identity.GetComponent<Schedulable>();
                if (member == null || member.GetSchedule() == null || member.GetSchedule().GetBlocks().Count != 24)
                    throw new ArgumentException("Duplicant requires a 24-block schedule: " + id);
                members.Add(System.Tuple.Create(id, shift, member));
            }
            var manager = ScheduleManager.Instance;
            if (manager == null) throw new InvalidOperationException("Schedule manager unavailable");
            var existing = manager.GetSchedules().Where(s => s != null).ToList();
            var groups = new[] { "Worktime", "Recreation", "Sleep" }.ToDictionary(id => id, id => Db.Get().ScheduleGroups.Get(id));
            if (groups.Values.Any(g => g == null)) throw new InvalidOperationException("Native schedule groups unavailable");
            var names = Enumerable.Range(1, shifts).Select(i => prefix + i).ToArray();
            var targets = new Schedule[shifts];
            var reserved = new HashSet<Schedule>();
            // 名称冲突必须在任何写入前处理。已有同名班若含未指定成员，只能在完全无需改动时复用。
            for (int i = 0; i < shifts; i++)
            {
                var named = existing.Where(s => s.name == names[i]).ToArray();
                if (named.Length > 1) throw new ArgumentException("Duplicate schedule name: " + names[i]);
                if (named.Length == 0) continue;
                var target = named[0];
                if (target.GetBlocks().Count != 24 || target.isDefaultForBionics || ((!Matches(target, blocks[i]) || target.alarmActivated) && !SafeToReuse(target, selected)))
                    throw new ArgumentException("Schedule name conflicts with a protected schedule: " + names[i]);
                targets[i] = target;
                reserved.Add(target);
            }
            string defaultName = STRINGS.UI.SCHEDULESCREEN.SCHEDULE_NAME_DEFAULT.ToString();
            for (int i = 0; i < shifts; i++)
            {
                if (targets[i] != null) continue;
                var target = existing.Where(s => !reserved.Contains(s) && s.GetBlocks().Count == 24 && !s.isDefaultForBionics && SafeToReuse(s, selected))
                    .Where(s => s.name == defaultName || s.name == "默认标准日程表" || (s.name != null && s.name.StartsWith(LegacyPrefix, StringComparison.Ordinal) &&
                        CrewScheduleLayout.TryTaggedOrigin(s.name, LegacyPrefix, out _)))
                    .OrderByDescending(s => Matches(s, blocks[i])).FirstOrDefault();
                if (target != null) { targets[i] = target; reserved.Add(target); }
            }
            // AddSchedule 会按组的默认长度展开。复制一张完整日表后逐格覆盖。
            var template = existing.FirstOrDefault(s => !s.isDefaultForBionics && s.GetBlocks().Count == 24);
            if (template == null) throw new InvalidOperationException("No standard 24-block template");
            for (int i = 0; i < shifts; i++)
            {
                var target = targets[i] ?? (targets[i] = manager.DuplicateSchedule(template));
                if (target.name == names[i] && !target.alarmActivated && Matches(target, blocks[i])) continue;
                if (!Matches(target, blocks[i]))
                    for (int b = 0; b < 24; b++) target.SetBlockGroup(b, groups[blocks[i][b]]);
                target.name = names[i];
                target.alarmActivated = false;
                target.onChanged?.Invoke(target);
                if (target.name != names[i] || target.alarmActivated || !Matches(target, blocks[i]))
                    throw new InvalidOperationException("Schedule plan readback failed: " + names[i]);
            }
            foreach (var entry in members)
            {
                var target = targets[entry.Item2];
                var member = entry.Item3;
                if (member.GetSchedule() == target && target.IsAssigned(member) &&
                    !manager.GetSchedules().Any(s => s != target && s.IsAssigned(member))) continue;
                if (!target.IsAssigned(member)) target.Assign(member);
                foreach (var other in manager.GetSchedules().ToArray())
                    if (other != target && other.IsAssigned(member)) other.Unassign(member);
                member.OnScheduleBlocksChanged(target);
            }
            for (int i = 0; i < shifts; i++)
                if (targets[i].name != names[i] || targets[i].alarmActivated || !Matches(targets[i], blocks[i]))
                    throw new InvalidOperationException("Schedule plan readback failed: " + names[i]);
            foreach (var entry in members)
                if (entry.Item3.GetSchedule() != targets[entry.Item2])
                    throw new InvalidOperationException("Schedule assignment readback failed: " + entry.Item1);
            return new JObject { ["items"] = new JArray(targets.Select(target => new JObject {
                ["index"] = manager.GetSchedules().IndexOf(target), ["name"] = target.name,
                ["alarm"] = target.alarmActivated, ["blocks"] = new JArray(target.GetBlocks().Select(b => b.GroupId)),
                ["memberIds"] = new JArray(MemberIds(target))
            })) };
        }
    }
}
