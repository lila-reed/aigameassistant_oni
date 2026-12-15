using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>Lists and loads only verified earlier checkpoints belonging to the active colony.</summary>
    internal static class RollbackSaves
    {
        private const string SAVE_ID_FIELD = "lilaOniMcpSaveIdV1";
        private const string SAVE_NAME_FIELD = "lilaOniMcpSaveNameV1";
        private const int MIN_HEADER_BYTES = 16;
        private const int MAX_HEADER_BYTES = 1024 * 1024;
        private const uint CURRENT_BUILD = 766861;
        private const int CURRENT_SAVE_MAJOR = 7;
        private const int CURRENT_SAVE_MINOR = 39;
        private static readonly Dictionary<string, Candidate> authorizedTargets = new Dictionary<string, Candidate>(StringComparer.Ordinal);
        private static Candidate pendingLoad;
        private static bool loadedFile;
        private const int MAX_TARGETS = 24;

        /// <summary>Non-path metadata shown for a checkpoint and bound to its content fingerprint.</summary>
        internal sealed class Checkpoint
        {
            internal string Token { get; set; }
            internal string Colony { get; set; }
            internal int Cycle { get; set; }
            internal double? Seconds { get; set; }
            internal System.DateTime SavedAtUtc { get; set; }
            internal bool AutoSave { get; set; }
        }

        private sealed class Candidate
        {
            internal string Path;
            internal string Fingerprint;
            internal string SaveId;
            internal string Colony;
            internal int Cycle;
            internal double? Seconds;
            internal Guid ColonyId;
            internal System.DateTime SavedAtUtc;
            internal bool AutoSave;
        }

        /// <summary>Finds earlier compatible checkpoints for exactly the active save identity and colony.</summary>
        internal static IReadOnlyList<Checkpoint> List()
        {
            authorizedTargets.Clear();
            var bridge = Mod.Bridge;
            var saveId = bridge?.identity?.SaveId;
            var activeName = SaveGame.Instance?.BaseName;
            var activeInfo = SaveLoader.Instance?.GameInfo;
            if (string.IsNullOrEmpty(saveId) || string.IsNullOrEmpty(activeName) || activeInfo == null || activeInfo.Value.colonyGuid == Guid.Empty)
                return new List<Checkpoint>();

            var activePath = SaveLoader.GetActiveSaveFilePath();
            var colonyDirectory = SaveLoader.GetActiveSaveColonyFolder();
            var autoDirectory = SaveLoader.GetActiveAutoSavePath();
            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            AddSaveFiles(paths, colonyDirectory);
            AddSaveFiles(paths, autoDirectory);
            if (!string.IsNullOrEmpty(activePath)) paths.Add(activePath);

            var clock = GameClock.Instance;
            var candidates = new List<Candidate>();
            foreach (var path in paths)
            {
                try
                {
                    var fullPath = Path.GetFullPath(path);
                    if (!IsWithin(fullPath, colonyDirectory) && !IsWithin(fullPath, autoDirectory) && !PathEquals(fullPath, activePath)) continue;
                    if (!File.Exists(fullPath) || Path.GetExtension(fullPath) != SaveLoader.SAVE_EXTENSION) continue;
                    var header = ReadHeader(fullPath);
                    var info = SaveGame.GetFileInfo(fullPath);
                    if (info == null || !IsCompatible(info.first, info.second) ||
                        info.second.colonyGuid != activeInfo.Value.colonyGuid ||
                        !string.Equals(info.second.baseName, activeName, StringComparison.Ordinal)) continue;
                    if (!string.Equals((string)header[SAVE_ID_FIELD], saveId, StringComparison.Ordinal) ||
                        !string.Equals((string)header[SAVE_NAME_FIELD], activeName, StringComparison.Ordinal)) continue;
                    var timestamp = File.GetLastWriteTimeUtc(fullPath);
                    // 旧版文件头只有零基周期。缺少秒数时拒绝同周期候选，不能按文件写入时间猜测。
                    double? seconds = (double?)header[SaveIdentity.CLOCK_FIELD];
                    var cycle = info.second.numberOfCycles;
                    if (cycle < 0 || cycle > clock.GetCycle() || (seconds.HasValue
                        ? !McpRollback.Earlier(seconds.Value, cycle, clock.GetTimeAsDouble())
                        : cycle >= clock.GetCycle())) continue;
                    candidates.Add(new Candidate
                    {
                        Path = fullPath,
                        SaveId = saveId,
                        Colony = activeName,
                        ColonyId = info.second.colonyGuid,
                        Cycle = cycle,
                        Seconds = seconds,
                        SavedAtUtc = timestamp,
                        AutoSave = info.second.isAutoSave
                    });
                }
                catch { /* Corrupt, inaccessible, or concurrently changing files are not selectable. */ }
            }

            var result = new List<Checkpoint>();
            foreach (var candidate in candidates.OrderByDescending(c => c.Cycle).ThenByDescending(c => c.Seconds).ThenByDescending(c => c.SavedAtUtc).Take(MAX_TARGETS))
            {
                var token = Guid.NewGuid().ToString("N");
                authorizedTargets[token] = candidate;
                result.Add(new Checkpoint
                {
                    Token = token,
                    Colony = candidate.Colony,
                    Cycle = candidate.Cycle + 1,
                    Seconds = candidate.Seconds,
                    SavedAtUtc = candidate.SavedAtUtc,
                    AutoSave = candidate.AutoSave
                });
            }
            return result;
        }

        /// <summary>只为本次提议计算一次摘要，不逐个读取历史存档的主体。</summary>
        internal static bool Bind(string token)
        {
            if (!authorizedTargets.TryGetValue(token, out var target) || File.GetLastWriteTimeUtc(target.Path) != target.SavedAtUtc) return false;
            target.Fingerprint = Fingerprint(target.Path);
            return true;
        }

        /// <summary>原生读档成功的实际文件须与玩家同意的一致，自动存档可能被游戏重定向。</summary>
        internal static void LoadingFile(string path, bool ok)
        {
            loadedFile = false;
            try { loadedFile = ok && pendingLoad != null && PathEquals(path, pendingLoad.Path) && Fingerprint(path) == pendingLoad.Fingerprint; }
            catch { loadedFile = false; }
        }

        /// <summary>Loads a listed target only after the caller has approved its token and its bytes still match.</summary>
        internal static bool Load(string token)
        {
            Candidate target;
            if (string.IsNullOrEmpty(token) || !authorizedTargets.TryGetValue(token, out target)) return false;
            authorizedTargets.Remove(token);
            if (SaveGame.Instance == null ||
                !string.Equals(Mod.Bridge?.identity?.SaveId, target.SaveId, StringComparison.Ordinal) ||
                !string.Equals(SaveGame.Instance.BaseName, target.Colony, StringComparison.Ordinal)) return false;
            try
            {
                if (!File.Exists(target.Path) || !string.Equals(Fingerprint(target.Path), target.Fingerprint, StringComparison.Ordinal)) return false;
                var info = SaveGame.GetFileInfo(target.Path);
                if (info == null || !IsCompatible(info.first, info.second) ||
                    info.second.colonyGuid != SaveLoader.Instance.GameInfo.colonyGuid ||
                    !string.Equals(info.second.baseName, target.Colony, StringComparison.Ordinal)) return false;
                var header = ReadHeader(target.Path);
                if (!string.Equals((string)header[SAVE_ID_FIELD], target.SaveId, StringComparison.Ordinal) ||
                    !string.Equals((string)header[SAVE_NAME_FIELD], target.Colony, StringComparison.Ordinal)) return false;
                // 与原版 DLC 升级一样另存，绝不覆盖目标或更新当前档指针。
                var backup = Path.Combine(SaveLoader.GetActiveSaveColonyFolder(), "BeforeRollback-" + Guid.NewGuid().ToString("N") + SaveLoader.SAVE_EXTENSION);
                Mod.Bridge.replay.log.Flush(true);
                if (!PathEquals(SaveLoader.Instance.Save(backup, false, false), backup) ||
                    (string)ReadHeader(backup)[SAVE_ID_FIELD] != target.SaveId || SaveGame.GetFileInfo(backup) == null) return false;
                pendingLoad = target;
                loadedFile = false;
                LoadingOverlay.Load(() =>
                {
                    try
                    {
                        if (File.Exists(target.Path) && Fingerprint(target.Path) == target.Fingerprint) LoadScreen.DoLoad(target.Path);
                        else RollbackGame.Failed();
                    }
                    catch { RollbackGame.Failed(); }
                });
                return true;
            }
            catch { return false; }
        }

        /// <summary>Confirms that the approved save identity and cycle are now active after native loading.</summary>
        internal static bool LoadedTarget()
        {
            var target = pendingLoad;
            var active = SaveLoader.Instance?.GameInfo;
            return loadedFile && target != null && active.HasValue &&
                string.Equals(Mod.Bridge?.identity?.SaveId, target.SaveId, StringComparison.Ordinal) &&
                string.Equals(SaveGame.Instance?.BaseName, target.Colony, StringComparison.Ordinal) &&
                active.Value.colonyGuid == target.ColonyId && active.Value.numberOfCycles == target.Cycle;
        }

        private static void AddSaveFiles(HashSet<string> paths, string folder)
        {
            if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return;
            foreach (var path in Directory.GetFiles(folder, "*.sav", SearchOption.TopDirectoryOnly)) paths.Add(path);
        }

        private static bool IsCompatible(SaveGame.Header header, SaveGame.GameInfo info) =>
            header.buildVersion <= CURRENT_BUILD && info.saveMajorVersion == CURRENT_SAVE_MAJOR &&
            info.saveMinorVersion <= CURRENT_SAVE_MINOR && info.IsCompatableWithCurrentDlcConfiguration(out _, out _);

        private static JObject ReadHeader(string path)
        {
            using (var stream = File.OpenRead(path))
            using (var reader = new BinaryReader(stream, Encoding.UTF8, false))
            {
                if (stream.Length < MIN_HEADER_BYTES) throw new InvalidDataException();
                reader.ReadUInt32();
                var length = reader.ReadInt32();
                if (length <= 0 || length > MAX_HEADER_BYTES || reader.ReadUInt32() != 1) throw new InvalidDataException();
                reader.ReadInt32();
                var bytes = reader.ReadBytes(length);
                if (bytes.Length != length) throw new EndOfStreamException();
                return JObject.Parse(Encoding.UTF8.GetString(bytes));
            }
        }

        private static string Fingerprint(string path)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", string.Empty);
        }

        private static bool PathEquals(string first, string second) => !string.IsNullOrEmpty(first) && !string.IsNullOrEmpty(second) && string.Equals(Path.GetFullPath(first), Path.GetFullPath(second), StringComparison.OrdinalIgnoreCase);
        private static bool IsWithin(string file, string folder)
        {
            if (string.IsNullOrEmpty(folder)) return false;
            var root = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return Path.GetFullPath(file).StartsWith(root, StringComparison.OrdinalIgnoreCase);
        }
    }
}
