using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using Database;
using HarmonyLib;
using Klei.AI;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>选人页只添加按钮。点击时重新取得当前人选，不重建人物或修改打印舱。</summary>
    [HarmonyPatch(typeof(MinionSelectScreen), "OnSpawn")]
    internal static class OpeningCrew
    {
        private const string ButtonName = "Lila.ApplyOpeningStats";
        private const string Caption = "套用开局属性";

        [HarmonyPriority(Priority.Last)]
        private static void Postfix(MinionSelectScreen __instance, KButton ___proceedButton)
        {
            var proceed = ___proceedButton;
            if (proceed == null || proceed.transform.parent.Find(ButtonName) != null) return;
            try
            {
                var button = Util.KInstantiateUI<KButton>(proceed.gameObject, proceed.transform.parent.gameObject, true);
                button.name = ButtonName;
                button.ClearOnClick();
                button.transform.SetSiblingIndex(proceed.transform.GetSiblingIndex());
                var label = button.GetComponentInChildren<LocText>();
                label.text = Caption;
                var tip = button.GetComponent<ToolTip>() ?? button.gameObject.AddComponent<ToolTip>();
                tip.toolTipPosition = ToolTip.TooltipPosition.TopCenter;
                tip.tooltipPivot = new Vector2(0.5f, 0);
                tip.tooltipPositionOffset = new Vector2(0, 32);
                tip.toolTip = "前 3 个位置依次套用建造、研究、挖掘的兴趣、等级和特质。保留角色、姓名、外观和反应，跳过仿生人。";
                button.onClick += () => {
                    try
                    {
                        int count = Apply(__instance);
                        label.text = count > 0 ? "已套用 " + count + " 人" : "无适用人选";
                        UnityEngine.Debug.Log("[Lila.OniMcp] Applied starting stats to " + count + " existing candidates");
                    }
                    catch (Exception error)
                    {
                        label.text = "设置未完成";
                        UnityEngine.Debug.LogWarning("[Lila.OniMcp] Starting stats: " + error);
                    }
                    __instance.StartCoroutine(ResetLabel(label));
                };
            }
            catch (Exception error)
            {
                UnityEngine.Debug.LogWarning("[Lila.OniMcp] Starting button unavailable: " + error);
            }
        }

        private static IEnumerator ResetLabel(LocText label)
        {
            yield return new WaitForSecondsRealtime(2);
            if (label != null) label.text = Caption;
        }

        private static int Apply(MinionSelectScreen screen)
        {
            var slots = screen.GetComponentsInChildren<CharacterContainer>(false);
            var profiles = OpeningProfile.Create(DlcManager.IsContentSubscribed("DLC5_ID") &&
                Game.IsDlcActiveForCurrentSave("DLC5_ID"));
            var changes = new List<Change>();
            for (int i = 0; i < Math.Min(profiles.Length, slots.Length); i++)
            {
                var stats = slots[i].Stats;
                if (stats == null) throw new InvalidOperationException("人选仍在生成。");
                if (stats.personality?.model != GameTags.Minions.Models.Standard) continue;
                changes.Add(new Change(slots[i], profiles[i]));
            }
            try
            {
                foreach (var change in changes) change.Apply();
                return changes.Count;
            }
            catch
            {
                foreach (var change in changes) change.Restore();
                foreach (var change in changes)
                    try { change.Refresh(); } catch (Exception error) { UnityEngine.Debug.LogWarning(error.Message); }
                throw;
            }
        }

        private sealed class Change
        {
            private readonly CharacterContainer slot;
            private readonly MinionStartingStats stats;
            private readonly OpeningProfile profile;
            private readonly SkillGroup interest;
            private readonly Trait[] traits, savedTraits;
            private readonly Dictionary<string, int> levels;
            private readonly Dictionary<SkillGroup, float> interests;

            internal Change(CharacterContainer slot, OpeningProfile profile)
            {
                this.slot = slot;
                this.profile = profile;
                stats = slot.Stats;
                savedTraits = stats.Traits.ToArray();
                levels = stats.StartingLevels;
                interests = stats.skillAptitudes;
                interest = Db.Get().SkillGroups.resources.Single(g => g.Id == profile.Interest && g.allowAsAptitude);
                traits = profile.Traits.Select(id => Db.Get().traits.TryGet(id) ??
                    throw new InvalidOperationException("Missing trait " + id)).ToArray();
                // 不移除由角色自带的先天特质。
                if (stats.congenitaltrait != null && savedTraits.Contains(stats.congenitaltrait) && !traits.Contains(stats.congenitaltrait))
                    traits = traits.Concat(new[] { stats.congenitaltrait }).ToArray();
            }

            internal void Apply()
            {
                stats.Traits.Clear();
                stats.Traits.AddRange(traits);
                stats.skillAptitudes = new Dictionary<SkillGroup, float> { [interest] = 1f };
                stats.StartingLevels = levels.Keys.ToDictionary(key => key, key => 0);
                stats.StartingLevels[profile.Attribute] = profile.Level;
                Refresh();
            }

            internal void Restore()
            {
                stats.Traits.Clear();
                stats.Traits.AddRange(savedTraits);
                stats.skillAptitudes = interests;
                stats.StartingLevels = levels;
            }

            internal void Refresh()
            {
                // SetMinion 会重建模型并切回默认服装。仅让预览和数值列表读取同一候选的新属性。
                var preview = Traverse.Create(slot).Field("animController").GetValue<KBatchedAnimController>();
                if (preview != null)
                {
                    stats.ApplyTraits(preview.gameObject);
                    stats.ApplyExperience(preview.gameObject);
                }
                OptionalMods.RefreshStartingStats(stats);
                Traverse.Create(slot).Method("SetInfoText").GetValue();
                slot.StartCoroutine(Traverse.Create(slot).Method("SetAttributes").GetValue<IEnumerator>());
            }
        }
    }
}
