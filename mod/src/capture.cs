using System;
using System.Collections;
using System.IO;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>主线程截图，等待当前帧 UI 绘制完成后保存完整屏幕。</summary>
    public static class Capture
    {
        /// <summary>在本地控制目录中异步保存游戏画面，包含 HUD。</summary>
        public static JObject Request()
        {
            string directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Lila.OniMcp");
            Directory.CreateDirectory(directory);
            string path = Path.Combine(directory, "screenshot-" + System.DateTime.UtcNow.ToString("yyyyMMdd-HHmmss-fff") + "-" + Guid.NewGuid().ToString("N") + ".png");
            var host = new GameObject("Lila.OniMcp.Capture");
            UnityEngine.Object.DontDestroyOnLoad(host);
            host.AddComponent<CaptureRunner>().Begin(path);
            return new JObject { ["path"] = path };
        }
    }

    /// <summary>等待 Unity 帧末，此时界面和 HUD 已绘制到 backbuffer。</summary>
    public sealed class CaptureRunner : MonoBehaviour
    {
        /// <summary>启动帧末读回，调用者需处于 Unity 主线程。</summary>
        public void Begin(string path) => StartCoroutine(SaveAtEndOfFrame(path));

        /// <summary>读回整张屏幕并写入 PNG；失败仅记录安全错误，不影响游戏。</summary>
        private IEnumerator SaveAtEndOfFrame(string path)
        {
            yield return new WaitForEndOfFrame();
            Texture2D image = null;
            try
            {
                int width = Screen.width;
                int height = Screen.height;
                image = new Texture2D(width, height, TextureFormat.RGB24, false);
                image.ReadPixels(new Rect(0, 0, width, height), 0, 0, false);
                image.Apply(false, false);
                // 文件名只在写入完成后出现，避免读者拿到部分 PNG。
                string temporary = path + ".part";
                File.WriteAllBytes(temporary, image.EncodeToPNG());
                File.Move(temporary, path);
                Debug.Log("[Lila.OniMcp] Screenshot saved: " + path);
            }
            catch (Exception error)
            {
                Debug.LogWarning("[Lila.OniMcp] Screenshot failed: " + error.GetType().Name);
            }
            finally
            {
                if (image != null) UnityEngine.Object.Destroy(image);
                UnityEngine.Object.Destroy(gameObject);
            }
        }
    }
}
