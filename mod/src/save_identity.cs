using System;
using System.IO;
using System.Globalization;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>管理不含路径的存档身份、读档会话和宿主反馈偏好。</summary>
    internal sealed class SaveIdentity
    {
        internal const string CLOCK_FIELD = "lilaOniMcpSimSecondsV1";
        internal const string PLAN_REFS_FIELD = "lilaOniMcpPlanRefsV1";
        private const string ID_FIELD = "lilaOniMcpSaveIdV1";
        private const string NAME_FIELD = "lilaOniMcpSaveNameV1";
        private const string SETTING_FILE = "training-feedback.json";
        private const string PLAN_HEADS_DIRECTORY = "plan-heads";
        private const int MAX_PLAN_REFERENCE_FILES = 2048;
        private string saveId;
        private string saveName;
        private bool newColony;
        private bool pendingNewColony;
        private string session = Guid.NewGuid().ToString("N");
        private readonly string localAppDataPath;
        private JObject loadedPlanRefs = new JObject();
        private bool planLinked;
        private bool trainingFeedback;

        internal SaveIdentity(string localAppDataPath = null)
        {
            this.localAppDataPath = string.IsNullOrWhiteSpace(localAppDataPath)
                ? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
                : localAppDataPath;
            try
            {
                var folder = Path.Combine(this.localAppDataPath, "Lila.OniMcp");
                var file = Path.Combine(folder, SETTING_FILE);
                if (File.Exists(file)) trainingFeedback = JObject.Parse(File.ReadAllText(file))["enabled"]?.Value<bool>() ?? false;
            }
            catch { trainingFeedback = false; }
        }

        internal string SaveId => saveId;
        internal string Session => session;
        internal bool NewColony => newColony;
        internal bool TrainingFeedback => trainingFeedback;
        /// <summary>返回本次加载存档头中的引用快照，不包含本会话新增草稿。</summary>
        internal JObject LoadedPlanRefs => (JObject)loadedPlanRefs.DeepClone();
        /// <summary>指示本次加载的有效身份头是否曾包含规划引用字段。</summary>
        internal bool PlanLinked => planLinked;

        /// <summary>切档或加载失败时清除活动存档身份并更换会话。</summary>
        internal void ClearSave()
        {
            saveId = null;
            saveName = null;
            newColony = pendingNewColony;
            loadedPlanRefs = new JObject();
            planLinked = false;
            NewSession();
        }

        /// <summary>成功读档时恢复身份；旧档及复制到新档名的档案分配新身份。</summary>
        internal void Loaded(byte[] header, string currentName)
        {
            bool createdThisSession = pendingNewColony;
            ClearSave();
            newColony = createdThisSession;
            try
            {
                using (var reader = new JsonTextReader(new StringReader(Encoding.UTF8.GetString(header))) { MaxDepth = 32 })
                {
                    var root = JObject.Load(reader);
                    string id = (string)root[ID_FIELD];
                    string name = (string)root[NAME_FIELD];
                    if (Guid.TryParseExact(id, "N", out _) && !string.IsNullOrWhiteSpace(currentName)
                        && string.Equals(name, currentName, StringComparison.Ordinal))
                    {
                        saveId = id;
                        saveName = name;
                        planLinked = root.Property(PLAN_REFS_FIELD) != null;
                        loadedPlanRefs = ValidatePlanRefs(root[PLAN_REFS_FIELD] as JObject);
                    }
                }
            }
            catch { /* 不支持的头或旧档返回空，首次正常保存时分配。 */ }
        }

        /// <summary>在原版 JSON 头中追加身份字段，不改压缩数据和存档路径。</summary>
        internal byte[] Attach(byte[] header, string currentName, double? seconds = null)
        {
            if (string.IsNullOrWhiteSpace(currentName)) return header;
            if (!string.Equals(saveName, currentName, StringComparison.Ordinal))
            {
                if (newColony && string.IsNullOrEmpty(saveName) && !string.IsNullOrEmpty(saveId)) saveName = currentName;
                else
                {
                    saveId = Guid.NewGuid().ToString("N");
                    saveName = currentName;
                    loadedPlanRefs = new JObject();
                    planLinked = false;
                    NewSession();
                }
            }
            if (pendingNewColony) newColony = true;
            pendingNewColony = false;
            var root = McpChat.Parse(header);
            root[ID_FIELD] = saveId;
            root[NAME_FIELD] = saveName;
            if (seconds.HasValue) root[CLOCK_FIELD] = seconds.Value;
            root[PLAN_REFS_FIELD] = MergeSessionPlanRefs();
            return Encoding.UTF8.GetBytes(root.ToString(Formatting.None));
        }

        /// <summary>仅由原生选人确认事件调用；加载旧档永远不经过该事件。</summary>
        internal void MarkNewColony(string currentName)
        {
            pendingNewColony = newColony = true;
            if (string.IsNullOrEmpty(saveId))
            {
                saveId = Guid.NewGuid().ToString("N");
                loadedPlanRefs = new JObject();
                planLinked = false;
                NewSession();
            }
            if (!string.IsNullOrWhiteSpace(currentName)) saveName = currentName;
        }

        /// <summary>主菜单放弃开局或显式切换到存档时丢弃未完成的新档意图。</summary>
        internal void CancelNewColonyIntent()
        {
            pendingNewColony = false;
            newColony = false;
            saveId = null;
            saveName = null;
            NewSession();
        }

        /// <summary>从已校验的头快照合并本会话中宿主写入的引用文件。</summary>
        private JObject MergeSessionPlanRefs()
        {
            var merged = ValidatePlanRefs(loadedPlanRefs);
            if (!Guid.TryParseExact(saveId, "N", out _) || !Guid.TryParseExact(session, "N", out _)) return merged;
            try
            {
                string folder = Path.Combine(localAppDataPath, "Lila.OniMcp", PLAN_HEADS_DIRECTORY, saveId, session);
                if (!Directory.Exists(folder)) return merged;
                int inspected = 0;
                foreach (string file in Directory.EnumerateFiles(folder, "*.ref", SearchOption.TopDirectoryOnly))
                {
                    if (++inspected > MAX_PLAN_REFERENCE_FILES) break;
                    string owner = Path.GetFileNameWithoutExtension(file);
                    if (!ValidOwner(owner)) continue;
                    for (int attempt = 0; attempt < 3; attempt++)
                    {
                        string hash;
                        try
                        {
                            var info = new FileInfo(file);
                            if (info.Length > 128) break;
                            hash = File.ReadAllText(file, Encoding.UTF8);
                        }
                        catch { break; }
                        if (!ValidHash(hash)) break;

                        // 标记当前头可能纳入的草稿版本，供宿主清理被替换的历史 .ref。
                        try
                        {
                            string marker = Path.Combine(folder, owner + "." + hash + ".saved");
                            if (!File.Exists(marker)) File.WriteAllText(marker, string.Empty, Encoding.UTF8);
                        }
                        catch { break; }

                        // 宿主可能恰好原子替换了引用文件；重读变化后的版本，最多重试三次。
                        try
                        {
                            var info = new FileInfo(file);
                            if (info.Length > 128) break;
                            if (!string.Equals(File.ReadAllText(file, Encoding.UTF8), hash, StringComparison.Ordinal)) continue;
                        }
                        catch { break; }
                        merged[owner] = hash;
                        break;
                    }
                }
            }
            catch { /* 本机草稿索引不可用时不能阻塞游戏存档。 */ }
            return merged;
        }

        /// <summary>仅保留规范正整数账号键及小写 SHA-256 摘要。</summary>
        private static JObject ValidatePlanRefs(JObject source)
        {
            var result = new JObject();
            if (source == null) return result;
            foreach (var property in source.Properties())
                if (ValidOwner(property.Name) && property.Value.Type == JTokenType.String && ValidHash((string)property.Value))
                    result[property.Name] = (string)property.Value;
            return result;
        }

        /// <summary>验证不带前导零的正十进制账号编号。</summary>
        private static bool ValidOwner(string owner)
        {
            ulong value;
            return !string.IsNullOrEmpty(owner) && ulong.TryParse(owner, NumberStyles.None, CultureInfo.InvariantCulture, out value)
                && value > 0 && value.ToString(CultureInfo.InvariantCulture) == owner;
        }

        /// <summary>验证恰好 64 个小写十六进制字符。</summary>
        private static bool ValidHash(string hash)
        {
            if (hash == null || hash.Length != 64) return false;
            foreach (char c in hash) if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return false;
            return true;
        }

        /// <summary>持久化本机训练反馈开关，失败时保留内存设置。</summary>
        internal bool SetTrainingFeedback(bool enabled)
        {
            trainingFeedback = enabled;
            try
            {
                var folder = Path.Combine(localAppDataPath, "Lila.OniMcp");
                Directory.CreateDirectory(folder);
                File.WriteAllText(Path.Combine(folder, SETTING_FILE), new JObject { ["enabled"] = enabled }.ToString(Formatting.None));
            }
            catch { }
            return trainingFeedback;
        }

        /// <summary>给新会话或存档身份变化设置随机会话令牌。</summary>
        internal void NewSession() => session = Guid.NewGuid().ToString("N");
    }
}
