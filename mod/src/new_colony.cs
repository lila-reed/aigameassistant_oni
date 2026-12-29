using System;
using System.IO;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json.Linq;
using TMPro;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>通过原生主菜单流程创建新殖民地。</summary>
    internal static class NewColony
    {
        private const string SURVIVAL = "survival";
        private const string NO_SWEAT = "no_sweat";
        private const float REQUEST_TIMEOUT_SECONDS = 240f;
        /// <summary>空闲时同步手动设置的周期，指令和原生回执不等待该周期。</summary>
        private const float DRAFT_SAMPLE_INTERVAL = 0.5f;
        /// <summary>显式等待本机宿主选择。未确认时绝不自动启程。</summary>
        private static McpDraft draft;
        /// <summary>明确要求经典类地世界。</summary>
        private static bool terra, configure;
        private static string requestedDifficulty;
        private static int stage;
        private static float startedAt;
        private static float nextRead;
        private static float nextManualRead;

        /// <summary>当前新档自动化是否尚未完成。</summary>
        internal static bool Pending => stage != 0;

        /// <summary>从主线程请求新档；实际 UI 操作由后续主线程 Tick 执行。</summary>
        internal static bool Start(string request, McpDraft choices)
        {
            if (stage != 0 || Game.Instance != null || MainMenu.Instance == null)
                return false;

            var parts = request.Split(':');
            string normalized = parts[0].Trim().ToLowerInvariant();
            if (normalized != SURVIVAL && normalized != NO_SWEAT && normalized != "nosweat")
                throw new ArgumentException("difficulty must be survival or no_sweat", nameof(request));

            requestedDifficulty = normalized == "nosweat" ? NO_SWEAT : normalized;
            terra = parts.Contains("terra");
            configure = parts.Contains("cgm");
            if (configure) OptionalMods.Require("cgm");
            choices.Clear();
            draft = parts.Contains("draft") ? choices : null;
            nextRead = 0;
            nextManualRead = 0;
            startedAt = Time.realtimeSinceStartup;
            stage = 1;
            Debug.Log("[Lila.OniMcp] New colony request queued: " + requestedDifficulty);
            return true;
        }

        /// <summary>每帧由主线程调用，逐步推进原生新游戏界面。</summary>
        internal static void Tick()
        {
            if (stage == 0) return;
            try
            {
                if ((stage != 4 || draft == null) && Time.realtimeSinceStartup - startedAt > REQUEST_TIMEOUT_SECONDS)
                {
                    Debug.LogWarning("[Lila.OniMcp] New colony request timed out at stage " + stage);
                    Reset();
                    return;
                }

                if (stage == 1)
                {
                    // 原生入口会等待设置异步加载，再启动默认新游戏流程。
                    Invoke(MainMenu.Instance, "NewGame");
                    stage = 2;
                    return;
                }

                if (stage == 2)
                {
                    ModeSelectScreen mode = UnityEngine.Object.FindFirstObjectByType<ModeSelectScreen>();
                    if (mode == null) return;
                    Invoke(mode, requestedDifficulty == NO_SWEAT ? "OnClickNosweat" : "OnClickSurvival");
                    stage = 3;
                    Debug.Log("[Lila.OniMcp] Native difficulty selected: " + requestedDifficulty);
                    return;
                }

                if (stage == 3)
                {
                    var category = UnityEngine.Object.FindFirstObjectByType<ClusterCategorySelectionScreen>();
                    if (category != null)
                    {
                        Invoke(category, "OnClickOption", DlcManager.IsExpansion1Active()
                            ? (terra ? ProcGen.ClusterLayout.ClusterCategory.SpacedOutVanillaStyle :
                                ProcGen.ClusterLayout.ClusterCategory.SpacedOutStyle) : ProcGen.ClusterLayout.ClusterCategory.Vanilla);
                        Debug.Log("[Lila.OniMcp] Selected native cluster category");
                        return;
                    }
                    ColonyDestinationSelectScreen destination = UnityEngine.Object.FindFirstObjectByType<ColonyDestinationSelectScreen>();
                    if (destination == null) return;
                    // 仅导航到世界选择，等待玩家确认星图。不生成地图或确认选人。
                    if (configure)
                    {
                        Reset();
                        return;
                    }
                    // 主菜单仅使用原生难度预设，不写沙盒标志。
                    if (CustomGameSettings.Instance.GetCurrentQualitySettingLevelId(Klei.CustomSettings.CustomGameSettingConfigs.SandboxMode) == "Enabled")
                        throw new InvalidOperationException("New-game preset unexpectedly requests sandbox");
                    // 验证实际选中项，保留游戏的默认设置与随机种子。
                    var settings = CustomGameSettings.Instance;
                    var cluster = settings.GetCurrentClusterLayout();
                    if (terra && cluster?.coordinatePrefix != (DlcManager.IsExpansion1Active() ? "V-SNDST-C" : "SNDST-A"))
                        throw new InvalidOperationException("Expected native Terra, got " + cluster?.filePath);
                    Debug.Log("[Lila.OniMcp] World " + cluster?.filePath + ", coordinate " + settings.GetSettingsCoordinate());
                    Invoke(destination, "LaunchClicked");
                    stage = 4;
                    Debug.Log("[Lila.OniMcp] Native default world launch requested");
                    return;
                }

                // 明确要求选人时，仅对当前版本候选执行本机宿主确认的原生按钮操作。
                if (stage == 4 && UnityEngine.Object.FindFirstObjectByType<MinionSelectScreen>() != null)
                {
                    MinionSelectScreen selection = UnityEngine.Object.FindFirstObjectByType<MinionSelectScreen>();
                    if (draft != null && !ChooseCrew(selection)) return;
                    if (EnsureUniqueColonyName(selection))
                    {
                        startedAt = Time.realtimeSinceStartup;
                        Invoke(selection, "OnProceed");
                        stage = 5;
                        Debug.Log("[Lila.OniMcp] Confirmed native starting crew");
                    }
                    return;
                }

                // 新基地创建事件会启动后台模拟；等实体和存档元数据就绪再释放请求。
                if (stage == 5 && Game.Instance != null && SaveGame.Instance != null &&
                    Components.LiveMinionIdentities.Count >= 3 && !string.IsNullOrEmpty(SaveGame.Instance.BaseName))
                {
                    // 欢迎动画完成后才有原生首次存档。过早暂停会阻塞复制人出生动画。
                    if (!File.Exists(SaveLoader.GetActiveSaveFilePath())) return;
                    var welcome = UnityEngine.Object.FindFirstObjectByType<WattsonMessage>();
                    if (welcome != null && welcome.IsActive()) welcome.Deactivate();
                    if (SpeedControlScreen.Instance != null && !SpeedControlScreen.Instance.IsPaused)
                        SpeedControlScreen.Instance.Pause(false);
                    Debug.Log("[Lila.OniMcp] New colony ready: " + SaveGame.Instance.BaseName);
                    Reset();
                }
            }
            catch (Exception error)
            {
                Debug.LogWarning("[Lila.OniMcp] Start new colony failed: " + error);
                Reset();
            }
        }

        /// <summary>选人阶段只读取原生候选、重抽或启程，不写属性或特质。</summary>
        private static bool ChooseCrew(MinionSelectScreen selection)
        {
            if (Time.realtimeSinceStartup < nextRead && !draft.NeedsSample) return false;
            nextRead = Time.realtimeSinceStartup + DRAFT_SAMPLE_INTERVAL;
            var slots = selection.GetComponentsInChildren<CharacterContainer>(true).Where(c => c.Stats != null).ToArray();
            if (slots.Length != McpDraft.SLOTS) { draft.InvalidateSnapshot(false); return false; }
            var choice = CaptureDraft(slots, draft, requestedDifficulty, false);
            if (choice == null) return false;
            if ((string)choice["op"] == "accept") return true;
            Reshuffle(slots, choice, draft);
            return false;
        }

        /// <summary>采集原生选人屏快照并处理允许的重抽请求，不接受玩家确认。</summary>
        internal static void UpdateManualDraft(MinionSelectScreen selection, McpDraft choices)
        {
            if (choices == null) return;
            if (Time.realtimeSinceStartup < nextManualRead && !choices.NeedsSample) return;
            nextManualRead = Time.realtimeSinceStartup + DRAFT_SAMPLE_INTERVAL;
            var slots = selection.GetComponentsInChildren<CharacterContainer>(true).Where(c => c.Stats != null).ToArray();
            if (slots.Length != McpDraft.SLOTS) { choices.InvalidateSnapshot(true); return; }
            var choice = CaptureDraft(slots, choices, null, true);
            if (choice == null || (string)choice["op"] != "reroll") return;
            Reshuffle(slots, choice, choices);
        }

        /// <summary>原生 Reshuffle 同步生成 Stats 并发出事件。只监听本次指定的槽位，下一帧再复核，不在回调内重入。</summary>
        private static void Reshuffle(CharacterContainer[] slots, JObject choice, McpDraft choices)
        {
            foreach (int index in choice["slots"].Values<int>())
            {
                CharacterContainer target = slots[index];
                void Completed(CharacterContainer sender)
                {
                    if (sender != target) return;
                    choices.NotifyNativeReshuffle();
                    nextRead = nextManualRead = 0;
                }
                target.OnReshuffled += Completed;
                try { target.Reshuffle(true); }
                finally { target.OnReshuffled -= Completed; }
            }
        }

        /// <summary>读取当前候选和可见的原生开局设置，修订号随快照变化。</summary>
        private static JObject CaptureDraft(CharacterContainer[] slots, McpDraft choices, string difficulty, bool manual)
        {
            var settings = CustomGameSettings.Instance;
            var screen = JObject.FromObject(new
            {
                cluster = settings.GetCurrentClusterLayout()?.filePath,
                seed = settings.GetCurrentWorldgenSeed(), coordinate = settings.GetSettingsCoordinate(),
                difficulty = difficulty ?? "native-current",
                levels = settings.QualitySettings.Values.Where(c =>
                    new[] {"CalorieBurn","Stress","Morale","ImmuneSystem","Durability","StressBreaks"}.Contains(c.id))
                    .ToDictionary(c => c.id, c => settings.GetCurrentQualitySettingLevelId(c)),
                sandbox = settings.GetCurrentQualitySettingLevelId(Klei.CustomSettings.CustomGameSettingConfigs.SandboxMode),
                candidates = slots.Select((c, i) => new
                {
                    slot = i, name = c.Stats.Name, model = c.Stats.personality.model.ToString(),
                    interests = c.Stats.skillAptitudes.Where(a => a.Value > 0).Select(a => a.Key.Id),
                    attributes = c.Stats.StartingLevels.ToDictionary(a => a.Key, a => a.Value),
                    traits = c.Stats.Traits.Select(t => new { id = t.Id, name = t.GetName(), disabled = t.disabledChoreGroups?.Select(g => g.Id) }),
                    stress = c.Stats.stressTrait?.Id, joy = c.Stats.joyTrait?.Id
                })
            });
            return choices.Update(screen, manual);
        }

        /// <summary>给新殖民地设置不会覆盖本地或云端旧殖民地的唯一名称。</summary>
        private static bool EnsureUniqueColonyName(MinionSelectScreen selection)
        {
            int readyMinions = 0;
            foreach (CharacterContainer container in selection.GetComponentsInChildren<CharacterContainer>(true))
                if (container.Stats != null) readyMinions++;
            if (readyMinions != 3) return false;
            FieldInfo inputFieldInfo = typeof(BaseNaming).GetField("inputField", BindingFlags.Instance | BindingFlags.NonPublic);
            BaseNaming naming = UnityEngine.Object.FindFirstObjectByType<BaseNaming>();
            if (naming == null || inputFieldInfo == null) throw new InvalidOperationException("Native colony name editor unavailable");
            KInputTextField field = (KInputTextField)inputFieldInfo.GetValue(naming);
            string name = "MCP-" + requestedDifficulty + "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
            string localPath = Path.Combine(SaveLoader.GetSavePrefixAndCreateFolder(), name);
            string cloudPrefix = SaveLoader.GetCloudSavePrefix();
            string cloudPath = cloudPrefix == null ? null : Path.Combine(cloudPrefix, name);
            if (Directory.Exists(localPath) || (cloudPath != null && Directory.Exists(cloudPath)))
                throw new IOException("Generated colony name already exists");
            ((TMP_InputField)field).text = name;
            Invoke(naming, "OnEndEdit", name);
            if (SaveGame.Instance.BaseName != name) throw new InvalidOperationException("Native save name rejected");
            return true;
        }

        /// <summary>兼容含参数的原生私有/公开方法反射调用。</summary>
        private static void Invoke(object target, string methodName, params object[] arguments)
        {
            MethodInfo method = target.GetType().GetMethod(methodName, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
            if (method == null) throw new MissingMethodException(target.GetType().FullName, methodName);
            method.Invoke(target, arguments);
        }

        /// <summary>玩家从交互选人返回时释放请求。已确认启程的阶段仍等待首次保存。</summary>
        internal static void LeaveDraft()
        {
            if (stage == 4 && draft != null) Reset();
        }

        /// <summary>结束本次请求并清空临时状态。</summary>
        private static void Reset()
        {
            draft?.Clear();
            draft = null;
            stage = 0;
            requestedDifficulty = null;
        }
    }
}
