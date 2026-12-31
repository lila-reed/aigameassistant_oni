using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Klei.AI;
using Newtonsoft.Json.Linq;
using TUNING;

namespace Lila.OniMcp
{
    internal static partial class CompatDss
    {
        // 开局只替换普通正负特质，保留世界赠送的基础游泳和特殊身份。
        private static readonly HashSet<string> StartingTraits = new HashSet<string>
        {
            "ConstructionUp", "MoleHands", "FastLearner", "Twinkletoes", "DiversLung", "StrongArm",
            "Greasemonkey", "GreenThumb", "RanchingUp", "FrostProof", "EarlyBird", "NightOwl",
            "GrantSkill_Mining1", "GrantSkill_Ranching1", "GrantSkill_Suits1", "GrantSkill_Cooking1",
            "ArtDown", "CaringDown", "CookingDown", "RanchingDown", "BotanistDown", "ScaredyCat"
        };

        private static JObject TraitOptions(VisibleCandidate item)
        {
            var options = new JObject();
            var stats = item.Stats;
            if (!item.IsStarter || stats.personality?.model.Name != "Minion") return options;
            var current = new HashSet<string>(stats.Traits.Where(t => t != null).Select(t => t.Id));
            var active = stats.skillAptitudes.Where(a => a.Value > 0).Select(a => a.Key.IdHash).ToList();
            var existing = DUPLICANTSTATS.GOODTRAITS.Concat(DUPLICANTSTATS.BADTRAITS)
                .Concat(DUPLICANTSTATS.NEEDTRAITS).Concat(DUPLICANTSTATS.SPECIALTRAITS)
                .Concat(DUPLICANTSTATS.CONGENITALTRAITS).Where(t => current.Contains(t.id)).ToList();
            foreach (var pool in new[] { DUPLICANTSTATS.GOODTRAITS, DUPLICANTSTATS.BADTRAITS })
            {
                foreach (var old in pool.Where(t => current.Contains(t.id) && t.id != "GrantSkill_Swimming" && !t.doNotGenerateTrait))
                {
                    var choices = new JArray();
                    foreach (var next in pool)
                    {
                        if (!StartingTraits.Contains(next.id) || current.Contains(next.id) || next.doNotGenerateTrait ||
                            !DlcManager.IsCorrectDlcSubscribed(next.requiredDlcIds, next.forbiddenDlcIds) ||
                            next.mutuallyExclusiveAptitudes?.Any(active.Contains) == true ||
                            next.mutuallyExclusiveTraits?.Any(id => id != old.id && current.Contains(id)) == true ||
                            existing.Any(t => t.id != old.id && t.mutuallyExclusiveTraits?.Contains(next.id) == true) ||
                            Db.Get().traits.TryGet(next.id) == null) continue;
                        choices.Add(next.id);
                    }
                    if (choices.Count > 0) options[old.id] = choices;
                }
            }
            return options;
        }

        private static object ChangeTrait(Assembly mod, VisibleCandidate item, object manager, JObject change)
        {
            if (!item.IsStarter || change == null) throw new ArgumentException("Expected a starting crew trait replacement");
            McpInput.Only(change, "from", "to");
            string from = McpInput.Text(change, "from"), to = McpInput.Text(change, "to");
            if (!(TraitOptions(item)[from] is JArray choices) || !choices.Values<string>().Contains(to))
                throw new ArgumentException("Read traitOptions again and select a compatible replacement");
            var stats = item.Stats;
            var old = stats.Traits.ToList();
            var points = stats.StartingLevels.ToArray();
            var source = old.Single(t => t.Id == from);
            var target = Db.Get().traits.TryGet(to);
            var remove = manager.GetType().GetMethod("RemoveTrait", INSTANCE, null, new[] { typeof(Trait) }, null);
            var add = manager.GetType().GetMethod("AddTrait", INSTANCE, null, new[] { typeof(Trait) }, null);
            if (remove == null || add == null || target == null) throw new InvalidOperationException("DSS trait editor unavailable");
            try
            {
                // 顺序与 DSS 选人页一致。特质自带的预算变化由 DSS 重新分配。
                remove.Invoke(manager, new object[] { source });
                add.Invoke(manager, new object[] { target });
                RecalculateDss(mod, stats);
                RefreshCandidate(mod, item.Container);
                if (stats.Traits.Count != old.Count || stats.Traits.Contains(source) || !stats.Traits.Contains(target) ||
                    old.Any(t => t != source && !stats.Traits.Contains(t)))
                    throw new InvalidOperationException("DSS did not apply the requested trait replacement");
                return new { applied = true, candidate = ToRecord(mod, item), accepted = false };
            }
            catch
            {
                stats.Traits.Clear();
                stats.Traits.AddRange(old);
                stats.StartingLevels.Clear();
                foreach (var pair in points) stats.StartingLevels[pair.Key] = pair.Value;
                try { RecalculateDss(mod, stats); RefreshCandidate(mod, item.Container); } catch { }
                throw;
            }
        }
    }
}
