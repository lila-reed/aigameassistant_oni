using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>本地开局设置，所有修改均使用游戏原生接口。</summary>
    internal static class OpeningSettings
    {
        private static readonly Dictionary<string, int> Baseline = new Dictionary<string, int> {
            ["LifeSupport"] = 5, ["MedicalAid"] = 5, ["Rocketry"] = 5, ["Combat"] = 4,
            ["Toggle"] = 4, ["Basekeeping"] = 4, ["Storage"] = 3, ["Cook"] = 2,
            ["Research"] = 2, ["MachineOperating"] = 2, ["Farming"] = 2, ["Ranching"] = 2,
            ["Build"] = 2, ["Dig"] = 2, ["Art"] = 1, ["Hauling"] = 1
        };
        private static readonly Dictionary<string, string> Careers = new Dictionary<string, string> {
            ["Building"] = "Build", ["Mining"] = "Dig", ["Digging"] = "Dig", ["Research"] = "Research",
            ["Cooking"] = "Cook", ["Farming"] = "Farming", ["Ranching"] = "Ranching",
            ["Technicals"] = "MachineOperating", ["Operating"] = "MachineOperating"
        };
        private static readonly string[] Medicine = { "BasicBooster", "BasicRadPill", "IntermediateBooster" };

        /// <summary>设置六班、工作优先级、禁药和全局消毒，并核对结果。</summary>
        internal static string Apply()
        {
            try
            {
                if (SaveGame.Instance == null || Immigration.Instance == null || ConsumerManager.instance == null)
                    throw new InvalidOperationException("游戏或殖民地设置尚未就绪");
                var crew = Components.LiveMinionIdentities.Where(i => i != null)
                    .OrderBy(i => i.GetComponent<KPrefabID>()?.InstanceID ?? -1).ToArray();
                if (crew.Length == 0) throw new InvalidOperationException("没有存活复制人");
                var groups = Db.Get().ChoreGroups.resources.Where(g => g != null && g.userPrioritizable &&
                    g.choreTypes != null && g.choreTypes.Count > 0).ToArray();
                var defaultGroups = Db.Get().ChoreGroups.resources.Where(g => g != null && g.userPrioritizable).ToArray();
                var defaults = ConsumerManager.instance.DefaultForbiddenTagsList;
                var medicines = Medicine.Where(t => ConsumerManager.instance.isDiscovered(new Tag(t))).ToArray();
                var members = new List<Member>();
                foreach (var identity in crew)
                {
                    int id = identity.GetComponent<KPrefabID>()?.InstanceID ?? -1;
                    var consumer = identity.GetComponent<ChoreConsumer>();
                    var diet = identity.GetComponent<ConsumableConsumer>();
                    var schedule = identity.GetComponent<Schedulable>()?.GetSchedule();
                    if (id <= 0 || consumer == null || diet == null)
                        throw new InvalidOperationException("复制人组件不完整：" + identity.GetProperName());
                    var resume = identity.GetComponent<MinionResume>();
                    string primary = null;
                    if (resume != null)
                        foreach (var aptitude in resume.AptitudeBySkillGroup.Where(p => p.Value > 0).OrderByDescending(p => p.Value))
                        {
                            var skill = Db.Get().SkillGroups.resources.FirstOrDefault(g => g.IdHash == aptitude.Key);
                            if (skill != null && Careers.TryGetValue(skill.Id, out var category) &&
                                groups.Any(g => g.Id == category && consumer.GetPersonalPriority(g) > 0))
                            { primary = category; break; }
                        }
                    var values = groups.Select(g => {
                        int old = consumer.GetPersonalPriority(g);
                        int desired = old == 0 ? 0 : g.Id == primary ? 3 :
                            Baseline.TryGetValue(g.Id, out int baseline) ? baseline : old;
                        return System.Tuple.Create(g, desired);
                    }).ToArray();
                    members.Add(new Member { Id = id, Consumer = consumer, Diet = diet, Values = values,
                        StandardSchedule = identity.gameObject.PrefabID().Name == "Minion" &&
                            schedule != null && schedule.GetBlocks().Count == 24 });
                }
                if (members.Select(m => m.Id).Distinct().Count() != members.Count)
                    throw new InvalidOperationException("复制人编号重复");
                var ordinary = members.Where(m => m.StandardSchedule).ToArray();
                var assignments = new JArray(ordinary.Select((m, i) => new JObject { ["id"] = m.Id, ["shift"] = i % 6 + 1 }));
                if (ordinary.Length != 0) CrewSchedulePlan.Apply(new JObject {
                    ["shifts"] = 6, ["prefix"] = "母星日程表", ["firstSleep"] = 22,
                    ["sleepBlocks"] = 2, ["recreationBlocks"] = 2, ["assignments"] = assignments
                });
                foreach (var group in defaultGroups)
                {
                    int old = Immigration.Instance.GetPersonalPriority(group);
                    int desired = old == 0 ? 0 : Baseline.TryGetValue(group.Id, out int value) ? value : old;
                    if (old != desired) Immigration.Instance.SetPersonalPriority(group, desired);
                    if (Immigration.Instance.GetPersonalPriority(group) != desired)
                        throw new InvalidOperationException("新人优先级回读失败：" + group.Id);
                }
                foreach (var member in members)
                    foreach (var item in member.Values)
                    {
                        if (member.Consumer.GetPersonalPriority(item.Item1) != item.Item2)
                            member.Consumer.SetPersonalPriority(item.Item1, item.Item2);
                        if (member.Consumer.GetPersonalPriority(item.Item1) != item.Item2)
                            throw new InvalidOperationException("个人优先级回读失败：" + member.Id + " / " + item.Item1.Id);
                    }
                foreach (string medicine in medicines)
                {
                    var tag = new Tag(medicine);
                    if (!defaults.Contains(tag)) defaults.Add(tag);
                    if (!defaults.Contains(tag)) throw new InvalidOperationException("新人禁药回读失败：" + medicine);
                    foreach (var member in members)
                    {
                        if (member.Diet.IsDietRestricted(medicine))
                        {
                            if (member.Diet.IsPermitted(medicine))
                                throw new InvalidOperationException("药品体质限制与许可不一致：" + member.Id);
                            continue;
                        }
                        if (member.Diet.IsPermitted(medicine)) member.Diet.SetPermitted(medicine, false);
                        if (member.Diet.IsPermitted(medicine))
                            throw new InvalidOperationException("个人禁药回读失败：" + member.Id + " / " + medicine);
                    }
                }
                SaveGame.Instance.enableAutoDisinfect = false;
                if (SaveGame.Instance.enableAutoDisinfect) throw new InvalidOperationException("全局消毒回读失败");
                return (ordinary.Length == 0 ? "没有普通日程，已跳过排班。" : ordinary.Length + " 人分配至六班，关闭闹铃，休闲和睡眠各 2 格。") +
                    (ordinary.Length < members.Count ? "保留仿生及非标准日程。" : "") +
                    "\n已设置 " + members.Count + " 人和新人的优先级，关闭自动消毒。\n" +
                    (medicines.Length == Medicine.Length ? "已禁用维生素咀嚼胶囊、基础辐射药丸、免疫增补剂。" :
                        "已禁用 " + medicines.Length + " 种预防药，跳过本局未开放的药品。");
            }
            catch (Exception error)
            {
                throw new InvalidOperationException("开局设置未核实完成，部分设置可能已生效，请检查后重试。" + error.Message, error);
            }
        }

        private sealed class Member
        {
            internal int Id;
            internal ChoreConsumer Consumer;
            internal ConsumableConsumer Diet;
            internal System.Tuple<ChoreGroup, int>[] Values;
            internal bool StandardSchedule;
        }
    }
}
