using System;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>在游戏原生确认对话框中显示一条 AI 助理提示。</summary>
    internal static class NativeAlert
    {
        /// <summary>本功能创建的唯一对话框，不接管游戏或其他模组的弹窗。</summary>
        private static ConfirmDialogScreen dialog;
        /// <summary>可由本机测试通过原生确认按钮完成提示。</summary>
        private static bool confirmed;

        /// <summary>当前由本功能显示的提示是否仍处于活动状态。</summary>
        internal static bool Visible => dialog != null && dialog.gameObject.activeInHierarchy;

        /// <summary>在游戏主线程显示单按钮提示；重复调用不会堆叠弹窗。</summary>
        internal static JObject Show(JObject args, string title = "AI 助理")
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "text");
            if (args["text"]?.Type != JTokenType.String)
                throw new ArgumentException("Expected string: text");
            string text = (string)args["text"];
            if (string.IsNullOrWhiteSpace(text) || text.Length > 240)
                throw new ArgumentException("text must contain 1..240 characters");
            if (text.IndexOf('<') >= 0 || text.IndexOf('>') >= 0)
                throw new ArgumentException("Rich text is not allowed");
            if (Visible) throw new InvalidOperationException("An assistant alert is awaiting acknowledgment");
            if (Global.Instance == null || Global.Instance.globalCanvas == null || ScreenPrefabs.Instance == null || ScreenPrefabs.Instance.ConfirmDialogScreen == null)
                throw new InvalidOperationException("Native confirmation dialog is unavailable");

            confirmed = false;
            dialog = KScreenManager.AddChild(Global.Instance.globalCanvas, ScreenPrefabs.Instance.ConfirmDialogScreen.gameObject)
                .GetComponent<ConfirmDialogScreen>();
            if (dialog == null) throw new InvalidOperationException("Native confirmation dialog prefab is invalid");
            dialog.onDeactivateCB = () => { dialog = null; };
            try
            {
                dialog.Activate();
                dialog.PopupConfirmDialog(text, () => { confirmed = true; }, null,
                    title_text: title, confirm_text: "确定");
                if (!Visible) throw new InvalidOperationException("Assistant alert did not open");
                return JObject.FromObject(new { visible = true, shown = true });
            }
            catch { Reset(); throw; }
        }

        /// <summary>只触发本功能当前弹窗的原生确定处理程序。</summary>
        internal static JObject Confirm(JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args);
            if (!Visible) throw new InvalidOperationException("No native AI assistant alert is visible");
            ConfirmDialogScreen ownDialog = dialog;
            ownDialog.OnSelect_OK();
            return JObject.FromObject(new { confirmed = confirmed, visible = Visible });
        }

        /// <summary>切换存档时仅关闭并清理本功能创建的弹窗。</summary>
        internal static void Reset()
        {
            ConfirmDialogScreen ownDialog = dialog;
            dialog = null;
            confirmed = false;
            if (ownDialog != null) ownDialog.Deactivate();
        }
    }
}
