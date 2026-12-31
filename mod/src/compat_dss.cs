using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using Database;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>读取和定制当前可见的 DSS 复制人候选，打印物资仅供查询。</summary>
    internal static partial class CompatDss
    {
        private const BindingFlags INSTANCE = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        private const BindingFlags STATIC = BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic;
        private const string SCREEN_TYPE = "SetStartDupes.UnityDuplicitySelectionScreen";
        private const string REFRESH_METHOD = "RefreshDuplicantPanel";

        internal static object Read(Assembly mod, JObject args)
        {
            if (mod == null) throw new ArgumentNullException(nameof(mod));
            McpInput.Only(args, "candidateId", "packages", "offset", "limit");
            if (args["packages"] != null && args["packages"].Type != JTokenType.Boolean) throw new ArgumentException("packages must be a boolean");
            object selectedId = args["candidateId"] == null ? null : (object)McpInput.Int(args, "candidateId", 0, 32);
            List<VisibleCandidate> visible = GetVisibleCandidates(mod);
            var candidates = new JArray();
            foreach (VisibleCandidate item in visible)
            {
                if (selectedId != null && item.Id != (int)selectedId) continue;
                candidates.Add(ToRecord(mod, item));
            }
            if (selectedId != null && candidates.Count == 0) throw new ArgumentException("Visible candidate not found");
            var result = new JObject
            {
                ["active"] = true,
                ["stage"] = visible.Any(item => item.IsStarter) ? "starting_crew" : "printing_pod",
                ["candidates"] = candidates,
                ["candidateCount"] = candidates.Count,
                ["availableInterests"] = new JArray(Db.Get().SkillGroups.resources.Where(g => g.allowAsAptitude).Select(g => g.Id)),
                ["carePackagePolicy"] = "Visible care packages are included for recommendation only. This adapter does not select, replace, or accept them."
            };
            if (args["packages"] != null && args["packages"].Type == JTokenType.Boolean && (bool)args["packages"])
            {
                int offset = args["offset"] == null ? 0 : McpInput.Int(args, "offset", 0, 100000);
                int limit = args["limit"] == null ? 50 : McpInput.Int(args, "limit", 1, 100);
                // DSS's frontend catalog builder calls Immigration.DestroyInstance().
                // Never initialize it, even from the starting crew screen.
                Immigration immigration = visible.Any(item => item.IsStarter) ? null : Immigration.Instance;
                var pool = immigration == null ? null : ReadMember(immigration, "carePackages") as List<CarePackageInfo>;
                result["packages"] = ReadPackageCatalog(pool, offset, limit, out int total);
                result["packageTotal"] = total;
                result["packageOffset"] = offset;
                result["packageLimit"] = limit;
                result["packageCatalogLoaded"] = pool != null;
                result["packagePolicy"] = "Live pool only. Conditional entries are not guaranteed to be available. Check actual offers in candidates.";
            }
            return result;
        }

        internal static object Apply(Assembly mod, JObject args)
        {
            if (mod == null) throw new ArgumentNullException(nameof(mod));
            McpInput.Only(args, "candidateId", "fingerprint", "attributes", "interests", "trait");
            int id = McpInput.Int(args, "candidateId", 0, 32);
            string expectedFingerprint = McpInput.Text(args, "fingerprint");
            JObject requested = args["attributes"] as JObject;
            if (new[] { "attributes", "interests", "trait" }.Count(key => args[key] != null) != 1)
                throw new ArgumentException("Choose exactly one of attributes, interests or trait");
            if (args["attributes"] != null && (requested == null || requested.Count == 0)) throw new ArgumentException("attributes must be a non-empty object of attribute IDs and integer levels");

            VisibleCandidate target = GetVisibleCandidates(mod).SingleOrDefault(item => item.Id == id);
            if (target == null) throw new InvalidOperationException("Candidate is no longer visible");
            if (target.Stats == null || target.Container == null) throw new InvalidOperationException("Candidate is a care package. Care packages are query-only.");
            string currentFingerprint = Fingerprint(target);
            if (!String.Equals(expectedFingerprint, currentFingerprint, StringComparison.Ordinal))
                throw new InvalidOperationException("Candidate changed or expired. Read the visible candidates again before applying.");

            var manager = Manager(mod, target.Stats);
            if (manager == null || IsBionic(manager)) throw new InvalidOperationException("DSS editing unavailable for this candidate");
            if (args["trait"] != null) return ChangeTrait(mod, target, manager, args["trait"] as JObject);
            if (args["interests"] != null)
            {
                if (args["attributes"] != null || !(args["interests"] is JArray values))
                    throw new ArgumentException("Edit interests first, then read the new point budget");
                return ChangeInterests(mod, target, manager, values);
            }
            IDictionary<string, int> levels = target.Stats.StartingLevels;
            int pointBudget = levels.Values.Sum();
            var replacement = new Dictionary<string, int>(levels, StringComparer.Ordinal);
            HashSet<string> interestAttributes = InterestAttributes(target.Stats);
            Dictionary<string, int> interestFloors = InterestAttributeFloors(mod, target.Stats);
            foreach (JProperty property in requested.Properties())
            {
                if (!replacement.ContainsKey(property.Name)) throw new ArgumentException("Attribute is not editable for this candidate: " + property.Name);
                if (!interestAttributes.Contains(property.Name)) throw new ArgumentException("Only attributes relevant to a current interest may be customized: " + property.Name);
                if (property.Value.Type != JTokenType.Integer) throw new ArgumentException("Attribute levels must be integers");
                int level = (int)property.Value;
                if (level < 0 || level > 100) throw new ArgumentOutOfRangeException(property.Name, "Attribute level must be between 0 and 100");
                replacement[property.Name] = level;
            }
            foreach (KeyValuePair<string, int> floor in interestFloors)
                if (replacement.TryGetValue(floor.Key, out int level) && level < floor.Value)
                    throw new InvalidOperationException("Attribute " + floor.Key + " is below the DSS minimum for current interests (" + floor.Value + ")");
            if (replacement.Values.Sum() != pointBudget)
                throw new InvalidOperationException("Recommendation must preserve the candidate's total attribute points (" + pointBudget + ")");

            Dictionary<string, int> previous = new Dictionary<string, int>(levels, StringComparer.Ordinal);
            try
            {
                foreach (KeyValuePair<string, int> pair in replacement) levels[pair.Key] = pair.Value;
                RecalculateDss(mod, target.Stats);
                RefreshCandidate(mod, target.Container);
            }
            catch
            {
                foreach (KeyValuePair<string, int> pair in previous) levels[pair.Key] = pair.Value;
                try { RecalculateDss(mod, target.Stats); RefreshCandidate(mod, target.Container); } catch { }
                throw;
            }
            string appliedFingerprint = Fingerprint(target);
            return new JObject
            {
                ["candidateId"] = id,
                ["fingerprint"] = appliedFingerprint,
                ["applied"] = true,
                ["pointBudget"] = pointBudget,
                ["attributes"] = JObject.FromObject(levels),
                ["selectionChanged"] = false,
                ["accepted"] = false
            };
        }

        private static List<VisibleCandidate> GetVisibleCandidates(Assembly mod)
        {
            if (mod.GetType(SCREEN_TYPE, false) == null) throw new InvalidOperationException("Duplicant Stat Selector is not loaded");
            var found = UnityEngine.Object.FindObjectsByType<CharacterSelectionController>(FindObjectsSortMode.None);
            var activeControllers = found.OfType<CharacterSelectionController>()
                .Where(controller => controller != null && controller.gameObject != null && controller.gameObject.activeInHierarchy)
                .ToArray();
            if (activeControllers.Length != 1) throw new InvalidOperationException("Expected exactly one visible candidate screen");
            var result = new List<VisibleCandidate>();
            foreach (CharacterSelectionController controller in activeControllers)
            {
                FieldInfo containersField = typeof(CharacterSelectionController).GetField("containers", INSTANCE);
                var containers = containersField == null ? null : containersField.GetValue(controller) as IEnumerable;
                if (containers == null) continue;
                int id = 0;
                foreach (object container in containers)
                {
                    if (container == null) continue;
                    Component component = container as Component;
                    if (component == null || !component.gameObject.activeInHierarchy) continue;
                    CharacterContainer character = container as CharacterContainer;
                    if (character != null && character.Stats != null)
                    {
                        result.Add(new VisibleCandidate(id, character, character.Stats, controller.IsStarterMinion));
                    }
                    else
                    {
                        CarePackageContainer care = container as CarePackageContainer;
                        if (care != null && care.Info != null) result.Add(new VisibleCandidate(id, care));
                    }
                    id++;
                }
            }
            if (result.Count == 0) throw new InvalidOperationException("No active starting-crew or printing-pod candidate screen is visible");
            if (result.Select(item => item.IsStarter).Distinct().Count() > 1) throw new InvalidOperationException("Multiple candidate screens are active");
            return result;
        }

        private static JObject ToRecord(Assembly mod, VisibleCandidate item)
        {
            if (item.Stats == null)
            {
                CarePackageInfo info = item.CarePackage.Info;
                return new JObject
                {
                    ["candidateId"] = item.Id,
                    ["kind"] = "care_package",
                    ["fingerprint"] = Fingerprint(item),
                    ["itemId"] = ReadMember(info, "id")?.ToString(),
                    ["quantity"] = Convert.ToDouble(ReadMember(info, "quantity") ?? 0f),
                    ["recommendationEligible"] = true,
                    ["writeable"] = false
                };
            }
            var manager = Manager(mod, item.Stats);
            var result = new JObject
            {
                ["candidateId"] = item.Id,
                ["kind"] = "duplicant",
                ["name"] = item.Stats.Name,
                ["disabled"] = JArray.FromObject(item.Stats.Traits.Where(t=>t?.disabledChoreGroups!=null).SelectMany(t=>t.disabledChoreGroups).Select(g=>g.Id).Distinct().ToArray()),
                ["model"] = item.Stats.personality == null ? null : item.Stats.personality.model.Name,
                ["fingerprint"] = Fingerprint(item),
                ["attributes"] = JObject.FromObject(item.Stats.StartingLevels),
                ["pointBudget"] = item.Stats.StartingLevels.Values.Sum(),
                ["interestAttributeFloors"] = JObject.FromObject(InterestAttributeFloors(mod, item.Stats)),
                ["traits"] = new JArray(item.Stats.Traits.Where(trait => trait != null).Select(trait => trait.Id)),
                ["interests"] = new JArray(item.Stats.skillAptitudes.Where(p=>p.Value>0).Select(p=>p.Key).Where(skill => skill != null).Select(skill => skill.Id)),
                ["writeable"] = manager != null && !IsBionic(manager)
            };
            if (item.IsStarter && (bool)result["writeable"])
            {
                result["traitOptions"] = TraitOptions(item);
                result["canResizeInterests"] = CanResizeInterests(mod, item, manager);
            }
            return result;
        }

        private static void RefreshCandidate(Assembly mod, CharacterContainer container)
        {
            Type assets = mod.GetType("SetStartDupes.ModAssets", true);
            MethodInfo refresh = assets.GetMethods(STATIC).SingleOrDefault(method => method.Name == REFRESH_METHOD &&
                method.GetParameters().Length == 2 && method.GetParameters()[0].ParameterType == typeof(CharacterContainer) &&
                method.GetParameters()[1].ParameterType == typeof(bool));
            if (refresh == null) throw new MissingMethodException(assets.FullName, REFRESH_METHOD);
            refresh.Invoke(null, new object[] { container, true });
        }

        private static HashSet<string> InterestAttributes(MinionStartingStats stats)
        {
            var result = new HashSet<string>(StringComparer.Ordinal);
            foreach (KeyValuePair<SkillGroup, float> interest in stats.skillAptitudes)
                if (interest.Key != null && interest.Value > 0f)
                    foreach (Klei.AI.Attribute attribute in interest.Key.relevantAttributes)
                        if (attribute != null) result.Add(attribute.Id);
            return result;
        }

        private static Dictionary<string, int> InterestAttributeFloors(Assembly mod, MinionStartingStats stats)
        {
            var result = new Dictionary<string, int>(StringComparer.Ordinal);
            Type assets = mod.GetType("SetStartDupes.ModAssets", true);
            MethodInfo minimum = assets.GetMethods(STATIC).SingleOrDefault(method => method.Name == "MinimumPointsPerInterest" &&
                method.GetParameters().Length == 2 && method.GetParameters()[0].ParameterType == typeof(MinionStartingStats));
            if (minimum == null) throw new MissingMethodException(assets.FullName, "MinimumPointsPerInterest");
            int baseFloor = Convert.ToInt32(minimum.Invoke(null, new object[] { stats, null }));
            var counts = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (KeyValuePair<SkillGroup, float> interest in stats.skillAptitudes)
                if (interest.Key != null && interest.Value > 0f)
                    foreach (Klei.AI.Attribute attribute in interest.Key.relevantAttributes)
                        if (attribute != null) counts[attribute.Id] = counts.TryGetValue(attribute.Id, out int count) ? count + 1 : 1;
            foreach (KeyValuePair<string, int> count in counts) result[count.Key] = baseFloor * count.Value;
            return result;
        }

        private static bool IsBionic(object manager) =>
            (bool)manager.GetType().GetMethod("IsBionicMinion", INSTANCE).Invoke(manager, null);

        private static MethodInfo InterestEditor(object manager, bool add) =>
            manager.GetType().GetMethod(add ? "AddInterest" : "RemoveInterest", INSTANCE, null,
                add ? new[] { typeof(SkillGroup), typeof(bool), typeof(int) } : new[] { typeof(SkillGroup), typeof(bool) }, null);

        private static bool CanResizeInterests(Assembly mod, VisibleCandidate item, object manager)
        {
            if (!item.IsStarter || item.Stats.personality?.model.Name != "Minion" ||
                InterestEditor(manager, true) == null || InterestEditor(manager, false) == null) return false;
            // Respect the same setting as the DSS add/remove buttons. Unknown versions keep equal-count editing.
            var config = mod.GetType("SetStartDupes.Config", false);
            var settings = config?.BaseType?.GetProperty("Instance", STATIC)?.GetValue(null);
            return settings != null && config.GetProperty("AddAndRemoveTraitsAndInterests", INSTANCE)?.GetValue(settings) is bool enabled && enabled;
        }

        private static object ChangeInterests(Assembly mod, VisibleCandidate target, object manager, JArray ids)
        {
            var stats = target.Stats;
            var old = stats.skillAptitudes.ToArray();
            var points = stats.StartingLevels.ToArray();
            var active = old.Where(p => p.Value > 0).Select(p => p.Key).ToList();
            if (ids.Count == 0 || ids.Any(v => v.Type != JTokenType.String))
                throw new ArgumentException("Provide the complete non-empty list of interest IDs");
            if (ids.Count != active.Count && (ids.Count > 3 || !CanResizeInterests(mod, target, manager)))
                throw new ArgumentException("Interest count change unavailable or outside the starting range 1..3");
            var groups = ids.Select(v => Db.Get().SkillGroups.resources.SingleOrDefault(g => g.allowAsAptitude && g.Id == (string)v)).ToList();
            if (groups.Contains(null) || groups.Distinct().Count() != groups.Count)
                throw new ArgumentException("Unknown or duplicate interest");
            var remove = active.Except(groups).ToArray();
            var add = groups.Except(active).ToArray();
            var replace = manager.GetType().GetMethod("ReplaceInterest", INSTANCE, null, new[]{ typeof(SkillGroup),typeof(SkillGroup) },null);
            if (replace == null) throw new MissingMethodException("DSS ReplaceInterest");
            try
            {
                // Replace matching pairs first so a 3 → 1 change never passes through an empty crew interest list.
                int pairs = Math.Min(remove.Length, add.Length);
                for (int i = 0; i < pairs; i++) replace.Invoke(manager, new object[] { remove[i], add[i] });
                for (int i = pairs; i < remove.Length; i++)
                    InterestEditor(manager, false).Invoke(manager, new object[] { remove[i], i == remove.Length - 1 });
                for (int i = pairs; i < add.Length; i++)
                    InterestEditor(manager, true).Invoke(manager, new object[] { add[i], i == add.Length - 1, 1 });
                RecalculateDss(mod,stats);
                RefreshCandidate(mod,target.Container);
                if (!new HashSet<SkillGroup>(stats.skillAptitudes.Where(p=>p.Value>0).Select(p=>p.Key)).SetEquals(groups))
                    throw new InvalidOperationException("DSS did not apply the requested interests");
                return new { applied = true, candidate = ToRecord(mod,target), accepted = false };
            }
            catch
            {
                stats.skillAptitudes.Clear();
                foreach (var pair in old) stats.skillAptitudes[pair.Key] = pair.Value;
                stats.StartingLevels.Clear();
                foreach (var pair in points) stats.StartingLevels[pair.Key] = pair.Value;
                try { RecalculateDss(mod,stats); RefreshCandidate(mod,target.Container); } catch { }
                throw;
            }
        }

        private static object Manager(Assembly mod, MinionStartingStats stats)
        {
            Type assets = mod.GetType("SetStartDupes.ModAssets", true);
            FieldInfo managersField = assets.GetField("DupeTraitManagers", STATIC);
            IDictionary managers = managersField == null ? null : managersField.GetValue(null) as IDictionary;
            return managers == null ? null : managers[stats];
        }

        internal static void RefreshStartingStats(Assembly mod, MinionStartingStats stats)
        {
            if (Manager(mod, stats) != null) RecalculateDss(mod, stats);
        }

        private static void RecalculateDss(Assembly mod, MinionStartingStats stats)
        {
            object manager = Manager(mod,stats);
            if (manager == null) throw new InvalidOperationException("DSS trait manager for this candidate is unavailable");
            MethodInfo recalculate = manager.GetType().GetMethod("RecalculateAll", INSTANCE, null, Type.EmptyTypes, null);
            if (recalculate == null) throw new MissingMethodException(manager.GetType().FullName, "RecalculateAll");
            recalculate.Invoke(manager, null);
        }

        private static JArray ReadPackageCatalog(List<CarePackageInfo> pool, int offset, int limit, out int total)
        {
            total = pool?.Count ?? 0;
            if (pool == null) return new JArray();
            // Preserve the live ordering and avoid calling eligibility delegates from other mods.
            return new JArray(pool.Skip(offset).Take(limit).Where(item => item != null).Select(item => new JObject
            {
                ["itemId"] = item.id,
                ["quantity"] = item.quantity,
                ["conditional"] = item.requirement != null,
                ["writeable"] = false
            }));
        }

        private static string Fingerprint(VisibleCandidate item)
        {
            var text = new StringBuilder().Append(item.Container != null ? item.Container.GetInstanceID() : item.CarePackage.GetInstanceID()).Append('|').Append(item.Id).Append('|').Append(item.IsStarter ? "start" : "print").Append('|');
            if (item.Stats != null)
            {
                text.Append(item.Stats.Name).Append('|').Append(item.Stats.personality == null ? "" : item.Stats.personality.model.Name).Append('|');
                foreach (KeyValuePair<string, int> level in item.Stats.StartingLevels.OrderBy(pair => pair.Key, StringComparer.Ordinal)) text.Append(level.Key).Append('=').Append(level.Value).Append(';');
                foreach (Trait trait in item.Stats.Traits.Where(trait => trait != null).OrderBy(trait => trait.Id, StringComparer.Ordinal)) text.Append("t=").Append(trait.Id).Append(';');
                foreach (KeyValuePair<SkillGroup, float> interest in item.Stats.skillAptitudes.Where(pair => pair.Key != null).OrderBy(pair => pair.Key.Id, StringComparer.Ordinal))
                    text.Append("i=").Append(interest.Key.Id).Append('=').Append(interest.Value.ToString("R", System.Globalization.CultureInfo.InvariantCulture)).Append(';');
            }
            else if (item.CarePackage != null)
            {
                text.Append(ReadMember(item.CarePackage.Info, "id")).Append('|').Append(ReadMember(item.CarePackage.Info, "quantity"));
            }
            using (SHA256 sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(text.ToString()))).Replace("-", "").ToLowerInvariant();
        }

        private static object ReadMember(object target, string name)
        {
            if (target == null) return null;
            Type type = target.GetType();
            FieldInfo field = type.GetField(name, INSTANCE);
            if (field != null) return field.GetValue(target);
            PropertyInfo property = type.GetProperty(name, INSTANCE);
            return property == null ? null : property.GetValue(target, null);
        }

        private sealed class VisibleCandidate
        {
            internal readonly int Id;
            internal readonly CharacterContainer Container;
            internal readonly MinionStartingStats Stats;
            internal readonly CarePackageContainer CarePackage;
            internal readonly bool IsStarter;
            internal VisibleCandidate(int id, CharacterContainer container, MinionStartingStats stats, bool starter) { Id = id; Container = container; Stats = stats; IsStarter = starter; }
            internal VisibleCandidate(int id, CarePackageContainer carePackage) { Id = id; CarePackage = carePackage; IsStarter = false; }
        }
    }
}
