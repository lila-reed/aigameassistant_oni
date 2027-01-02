using System;
using System.Collections.Generic;
using HarmonyLib;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>通知只跟随本次暂停，不依赖规则、弹窗或助手连接的生命周期。</summary>
    [HarmonyPatch(typeof(SpeedControlScreen), nameof(SpeedControlScreen.Unpause))]
    internal static class PauseNotice
    {
        private static Notification notice;
        private static readonly List<string> reasons = new List<string>();

        internal static void Show(string reason, string summary = null)
        {
            if (string.IsNullOrWhiteSpace(reason)) return;
            try
            {
                string text = reason.Replace('<', '＜').Replace('>', '＞').Replace('\r', ' ').Trim();
                if (!reasons.Contains(text)) reasons.Add(text);
                if (notice != null || NotificationManager.Instance == null) return;
                string title = summary ?? text.Split('\n')[0];
                if (title.Length > 22) title = title.Substring(0, 21) + "…";
                notice = new Notification("自动暂停 · " + title, NotificationType.Neutral,
                    (_, __) => string.Join("\n", reasons), expires: false);
                NotificationManager.Instance.AddNotification(notice);
            }
            catch (Exception e) { Debug.LogWarning("[Lila.OniMcp] Pause notice: " + e.Message); }
        }

        private static void Postfix(SpeedControlScreen __instance)
        {
            if (!__instance.IsPaused) Clear();
        }

        internal static void Clear()
        {
            reasons.Clear();
            var previous = notice;
            notice = null;
            try
            {
                if (previous != null && NotificationManager.Instance != null) previous.Clear();
            }
            catch (Exception e) { Debug.LogWarning("[Lila.OniMcp] Clear pause notice: " + e.Message); }
        }
    }
}
