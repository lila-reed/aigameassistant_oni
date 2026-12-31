using System;
using UnityEngine;

namespace Lila.OniMcp
{
    public sealed partial class ChatWindow
    {
        private RectTransform openingDialog;

        private void RequestOpening()
        {
            if (openingDialog != null || GameClock.Instance == null || SaveGame.Instance == null) return;
            input.DeactivateInputField();
            int cycle = GameUtil.GetCurrentCycle();
            if (!OpeningProfile.RequiresConfirmation(cycle)) { ApplyOpening(); return; }
            ShowOpening("第 " + cycle + " 周期 · 确认重设开局配置？",
                "将重新分配普通复制人的六班日程，重设全员及新人的工作优先级，关闭自动消毒，并禁用三种预防药。\n\n已有分工和作息可能被覆盖。普通食物许可和仿生人维护班保留。",
                CAUTION, true);
        }

        private void ApplyOpening()
        {
            CloseOpening();
            try
            {
                string summary = OpeningSettings.Apply();
                ShowOpening("已应用开局设置", summary, GREEN, false);
            }
            catch (Exception error)
            {
                Debug.LogWarning("[Lila.OniMcp] Opening settings: " + error);
                ShowOpening("开局设置未完成", error.Message, RISK, false);
            }
        }

        private void ShowOpening(string title, string message, Color color, bool confirm)
        {
            openingDialog = Box(connection.transform.parent, "Opening", 0, 0, WIDTH, HEIGHT,
                new Color(0.03f, 0.03f, 0.09f, 0.76f));
            var dialog = Box(openingDialog, "OpeningMessage", 136, 138, 548, 264, PANEL);
            Box(dialog, "Header", 0, 0, 548, 56, DARK);
            TextAt(dialog, title, 20, 24, 0, 500, 56, color);
            TextAt(dialog, message, 17, 24, 60, 500, 128, Color.white);
            if (confirm)
            {
                MakeButton(dialog, "取消", 284, 204, 106, 38, DARK, CloseOpening);
                MakeButton(dialog, "确认重设", 402, 204, 122, 38, ACCENT, ApplyOpening);
            }
            else MakeButton(dialog, "知道了", 402, 204, 122, 38, TOOLBAR, CloseOpening);
        }

        private void CloseOpening()
        {
            if (openingDialog == null) return;
            openingDialog.gameObject.SetActive(false);
            Destroy(openingDialog.gameObject);
            openingDialog = null;
        }
    }
}
