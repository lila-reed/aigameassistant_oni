using System;
using HarmonyLib;
using KMod;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>由 Klei 加载一次，监听器跨存档保留。</summary>
    public sealed class Mod : UserMod2
    {
        /// <summary>游戏访问适配器，不跨线程共享游戏对象。</summary>
        private static readonly GameApi api = new GameApi();
        /// <summary>仅在主线程管理监听器生命周期。</summary>
        private static McpServer server;
        /// <summary>按实际时间采样，暂停时仍可刷新。</summary>
        private const float SAMPLE_SECONDS = 0.5f;
        /// <summary>下次读取游戏对象的时间。</summary>
        private static float nextSample;
        /// <summary>抑制连续采样失败时的重复日志。</summary>
        private static bool failed;

        /// <summary>基类会调用 PatchAll，端口冲突等错误不影响游戏继续加载。</summary>
        public override void OnLoad(Harmony harmony)
        {
            base.OnLoad(harmony);
            WindowsExit.Install();
            try
            {
                string folder = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Lila.OniMcp");
                System.IO.Directory.CreateDirectory(folder);
                string token = Guid.NewGuid().ToString("N");
                server = new McpServer(token: token);
                System.IO.File.WriteAllText(System.IO.Path.Combine(folder, "control.txt"), token);
                server.bridge.ui = ChatWindow.Command;
                server.bridge.attention.Load(folder);
                ReplayGame.Init(folder);
                ProductionMeter.Install(harmony);
                ConduitMeter.Install(harmony);
                PipeMeter.Install();
                RailMeter.Install();
                DropletMeter.Install();
                SteamMeter.Install();
                EnergyMeter.Install();
                ShearMeter.Install();
                CoralMeter.Install();
                TimerObserver.Install();
                CropMeter.Install(harmony);
                Application.runInBackground = true;
                server.load.focused = Application.isFocused;
                Application.quitting += server.Dispose;
                var draftMonitor = new GameObject("Lila.OniMcp.DraftMonitor");
                UnityEngine.Object.DontDestroyOnLoad(draftMonitor);
                draftMonitor.AddComponent<DraftMonitor>();
                UnityEngine.Debug.Log("[Lila.OniMcp] Listening on " + McpServer.URL);
            }
            catch (Exception error)
            {
                UnityEngine.Debug.LogWarning("[Lila.OniMcp] Cannot start: " + error);
            }
        }

        /// <summary>游戏 UI 及存档钩子共用当前桥接器。</summary>
        internal static McpBridge Bridge => server?.bridge;

        /// <summary>仅在活动主菜单处理命令。其他模组的常驻界面也可能占据顶层。</summary>
        [HarmonyPatch(typeof(MainMenu), nameof(MainMenu.ScreenUpdate))]
        private static class MenuTick
        {
            /// <summary>仅在界面状态变化时输出诊断。</summary>
            private static string previous;

            /// <summary>沿用原生继续游戏的版本和 DLC 检查。</summary>
            private static void Postfix(MainMenu __instance, bool topLevel)
            {
                if (server == null || Game.Instance != null) return;
                var button = __instance.Button_ResumeGame;
                bool visible = button != null && button.gameObject.activeInHierarchy;
                bool active = __instance.gameObject.activeInHierarchy && __instance.IsScreenActive();
                string state = (active ? "active" : "hidden") + (topLevel ? " top" : " covered")
                    + (visible ? " resume-visible" : " resume-hidden");
                if (state != previous)
                {
                    previous = state;
                    UnityEngine.Debug.Log("[Lila.OniMcp] Menu " + state);
                }
                server.load.focused = Application.isFocused;
                if (!active) return;
                if (!NewColony.Pending && Game.Instance == null && server.bridge.identity.NewColony)
                    server.bridge.identity.CancelNewColonyIntent();
                string command = server.load.Tick(visible ? "menu" : "blocked");
                if (command == null) return;
                try
                {
                    UnityEngine.Debug.Log("[Lila.OniMcp] Menu " + command + " focused=" + Application.isFocused);
                    if (command == McpProtocol.QUIT)
                    {
                        App.Quit();
                        return;
                    }
                    if (command.StartsWith(McpProtocol.NEW + ":", StringComparison.Ordinal))
                    {
                        if (!NewColony.Start(command.Substring(McpProtocol.NEW.Length + 1), server.load.draft))
                            throw new InvalidOperationException("Cannot start new game");
                        var runner = new GameObject("Lila.OniMcp.NewColony");
                        UnityEngine.Object.DontDestroyOnLoad(runner);
                        runner.AddComponent<NewGameRunner>();
                        return;
                    }
                    if (command.StartsWith(McpProtocol.NAMED + ":", StringComparison.Ordinal))
                    {
                        server.bridge.identity.CancelNewColonyIntent();
                        LoadColony(command.Substring(McpProtocol.NAMED.Length + 1));
                        return;
                    }
                    server.bridge.identity.CancelNewColonyIntent();
                    string save = SaveLoader.GetLatestSaveForCurrentDLC();
                    if (string.IsNullOrEmpty(save) || !System.IO.File.Exists(save))
                        throw new InvalidOperationException("No compatible save on disk");
                    UnityEngine.Debug.Log("[Lila.OniMcp] Resuming latest compatible save " +
                        System.IO.File.GetLastWriteTimeUtc(save).ToString("O"));
                    AccessTools.Method(typeof(MainMenu), "ResumeGame").Invoke(__instance, null);
                }
                catch (Exception error)
                {
                    server.load.Reset("starting");
                    UnityEngine.Debug.LogWarning("[Lila.OniMcp] Menu command failed: " + error);
                }
            }
        }

        /// <summary>只匹配游戏自己枚举的兼容存档，拒绝重名或路径。</summary>
        private static void LoadColony(string name)
        {
            string selected = null;
            foreach (var entry in SaveLoader.GetAllFiles(false))
            {
                if (System.IO.Path.GetFileNameWithoutExtension(entry.path) != name) continue;
                var info = SaveGame.GetFileInfo(entry.path);
                if (info == null || info.second.saveMajorVersion < 7 ||
                    !info.second.IsCompatableWithCurrentDlcConfiguration(out _, out _)) continue;
                if (selected != null) throw new InvalidOperationException("Ambiguous colony name");
                selected = entry.path;
            }
            if (selected == null) throw new ArgumentException("No compatible named colony");
            KCrashReporter.MOST_RECENT_SAVEFILE = selected;
            SaveLoader.SetActiveSaveFilePath(selected);
            LoadingOverlay.Load(SaveLoader.LoadScene);
        }

        /// <summary>跨场景驱动，仅在本机明确请求的新游戏流程存在。</summary>
        public sealed class NewGameRunner : MonoBehaviour
        {
            /// <summary>菜单阶段超时或失败也要解除加载占用，允许返回主菜单后重试。</summary>
            private void Update()
            {
                NewColony.Tick();
                if (NewColony.Pending) return;
                if (Game.Instance == null && server?.load.Phase == "loading") server.load.Reset("starting");
                UnityEngine.Object.Destroy(gameObject);
            }
        }

        /// <summary>跨场景观察原生选人界面，允许平台读取候选并仅重抽明确槽位。</summary>
        public sealed class DraftMonitor : MonoBehaviour
        {
            private static float nextSelectionScan;
            private static MinionSelectScreen currentSelection;
            private static bool wasSelecting;
            /// <summary>限频读取当前原生屏幕，避免每帧遍历全场景。</summary>
            internal static bool SelectionActive
            {
                get
                {
                    if (server != null && server.load.Phase == "playing" && !wasSelecting && !NewColony.Pending) return false;
                    if (Time.realtimeSinceStartup >= nextSelectionScan)
                    {
                        nextSelectionScan = Time.realtimeSinceStartup + 0.25f;
                        currentSelection = UnityEngine.Object.FindFirstObjectByType<MinionSelectScreen>();
                    }
                    return currentSelection != null && currentSelection.isActiveAndEnabled;
                }
            }

            private void Update()
            {
                bool selecting = SelectionActive;
                if (server != null) OptionalMods.Update(server.load.draft, selecting);
                if (selecting)
                {
                    wasSelecting = true;
                    server?.load.SetPhase("draft");
                    if (!NewColony.Pending)
                    {
                        NewColony.UpdateManualDraft(currentSelection, server?.load.draft);
                        server?.load.draft.SetManualSelection(true);
                    }
                    else server?.load.draft.SetManualSelection(false);
                    return;
                }
                if (wasSelecting)
                {
                    wasSelecting = false;
                    NewColony.LeaveDraft();
                    server?.load.draft.Clear();
                    if (server?.load.Phase == "draft") server.load.SetPhase(Game.Instance == null ? "starting" : "loading");
                }
            }

        }

        /// <summary>初次加载期间要求连续多次采样，排除场景初始化的瞬时数据。</summary>
        private static int samples;

        /// <summary>U60 的 Game.Update 在暂停时仍被调用，网络线程只读快照。</summary>
        [HarmonyPatch(typeof(Game), "Update")]
        private static class SampleGame
        {
            /// <summary>按全局网格和存活实体统计，周期由零基转为一基。</summary>
            private static void Postfix(Game __instance)
            {
                if (server == null) return;
                if (DraftMonitor.SelectionActive)
                {
                    server.load.SetPhase("draft");
                    server.latest = null;
                    samples = 0;
                    return;
                }
                if (__instance.IsLoading() || NewColony.Pending)
                {
                    server.latest = null;
                    samples = 0;
                    return;
                }
                float now = Time.realtimeSinceStartup;
                if (server.load.Phase == "playing") ReplayGame.Tick();
                if (now < nextSample)
                {
                    if (server.latest != null && server.load.Phase == "playing") server.bridge.Pump(api, false);
                    return;
                }
                if (now - nextSample > 1f) samples = 0;
                nextSample = now + SAMPLE_SECONDS;
                if (samples < 3)
                {
                    server.load.Reset("loading");
                    server.latest = null;
                    samples++;
                    return;
                }
                try
                {
                    var clock = GameClock.Instance;
                    var speed = SpeedControlScreen.Instance;
                    server.load.focused = Application.isFocused;
                    if (clock != null && speed != null && Grid.WidthInCells > 0 && Grid.HeightInCells > 0)
                    {
                        string command = server.load.Tick("playing");
                        if (command != null)
                        {
                            UnityEngine.Debug.Log("[Lila.OniMcp] Game " + command + " focused=" + Application.isFocused);
                            if (command==McpProtocol.PAUSE) server.bridge.attention.PlayerControl();
                            if (!speed.IsPaused)
                            {
                                speed.Pause(false);
                                if (command == McpProtocol.PAUSE) server.bridge.activity.Record("暂停游戏");
                            }
                            if (command == McpProtocol.QUIT)
                            {
                                SaveAndExit(__instance);
                                return;
                            }
                        }
                    }
                    if (server.load.Phase == "playing" && clock != null && speed != null)
                    {
                        double simSeconds = clock.GetTimeAsDouble();
                        GameApi.ObserveClock(simSeconds);
                        CrewAudit.Observe(simSeconds);
                        if (server.bridge.replay.log.Session == null) ReplayGame.Tick();
                        if (RollbackGame.Tick()) return;
                        SampleIncidents(server.bridge);
                        server.bridge.Pump(api, true);
                        StockMonitor.Tick(now, simSeconds);
                        ChatWindow.Tick();
                    }
                    server.latest = clock == null || speed == null || Grid.WidthInCells <= 0 || Grid.HeightInCells <= 0
                        ? null
                        : new Status(GameUtil.GetCurrentCycle(), Components.LiveMinionIdentities.Count,
                            Grid.WidthInCells, Grid.HeightInCells, speed.IsPaused, Application.isFocused);
                    failed = false;
                }
                catch (Exception error)
                {
                    server.latest = null;
                    if (!failed) UnityEngine.Debug.LogWarning("[Lila.OniMcp] Sampling failed: " + error);
                    failed = true;
                }
            }
        }

        /// <summary>只有玩家的暂停快捷键和按钮才取消已有控制授权。原生窗口的临时暂停不计入。</summary>
        [HarmonyPatch(typeof(SpeedControlScreen),nameof(SpeedControlScreen.TogglePause))]
        private static class PlayerPause
        {
            private static void Prefix() { if (Game.Instance!=null) Bridge?.attention.PlayerControl(); }
        }

        /// <summary>原生选人确认是区分新殖民地与读档的权威信号。</summary>
        [HarmonyPatch(typeof(MinionSelectScreen), "OnProceed")]
        private static class NewColonyConfirmed
        {
            private static void Postfix()
            {
                try
                {
                    Bridge?.identity.MarkNewColony(SaveGame.Instance?.BaseName);
                    server?.load.SetPhase("loading");
                }
                catch (Exception e) { UnityEngine.Debug.LogWarning("[Lila.OniMcp] New-colony identity: " + e.Message); }
            }
        }

        [HarmonyPatch(typeof(SpeedControlScreen),nameof(SpeedControlScreen.Unpause))]
        private static class ResumeObserved
        {
            private static void Postfix(SpeedControlScreen __instance)
            {
                if (!__instance.IsPaused) Bridge?.attention.Released();
            }
        }

        [HarmonyPatch(typeof(DeathMonitor.Instance),nameof(DeathMonitor.Instance.ApplyDeath))]
        private static class DeathObserved
        {
            private static void Postfix(DeathMonitor.Instance __instance)
            {
                try
                {
                    if (Game.Instance == null) return;
                    CrewAudit.Record("death", __instance.gameObject, "ApplyDeath");
                    crew.Death(__instance.gameObject.GetComponent<MinionIdentity>());
                }
                catch (Exception e) { UnityEngine.Debug.LogWarning("[Lila.OniMcp] Death signal: "+e.Message); }
            }
        }

        /// <summary>原生 Floodable 初次生成及液位变化都会调用该方法。</summary>
        [HarmonyPatch(typeof(Floodable), "OnElementChanged")]
        private static class FloodChanged
        {
            private static void Postfix(Floodable __instance) => colony.TrackFlood(__instance, __instance.IsFlooded);
        }

        /// <summary>拆除和卸载时清理淹没索引。</summary>
        [HarmonyPatch(typeof(Floodable), "OnCleanUp")]
        private static class FloodRemoved
        {
            private static void Prefix(Floodable __instance) => colony.TrackFlood(__instance, false);
        }

        private static CrewSignals crew = new CrewSignals();
        private static ColonySignals colony = new ColonySignals();
        private static bool signalFailure;
        /// <summary>监测故障不影响游戏和远程暂停；样本不全时不能据此宣告风险消失。</summary>
        private static void SampleIncidents(McpBridge bridge)
        {
            var attention = bridge.attention;
            attention.BeginSample();
            Exception fault = null;
            try { crew.Sample(attention.Observe); }
            catch (Exception error) { fault = error; }
            try { colony.Sample(attention.Observe); }
            catch (Exception error) { fault = error; }
            try { attention.EndSample(api, fault == null); }
            catch (Exception error) { fault = error; }
            if (fault != null && !signalFailure) UnityEngine.Debug.LogWarning("[Lila.OniMcp] Event sample: " + fault);
            signalFailure = fault != null;
        }

        /// <summary>仅在同步保存期间跟踪写盘成功后更新的存档指针。</summary>
        private static string savingPath;
        /// <summary>游戏写盘失败时也可能返回原路径，单凭返回值无法确认成功。</summary>
        private static bool saved;

        /// <summary>U60 SaveLoader.Save 关闭文件后才会更新活动路径。</summary>
        [HarmonyPatch(typeof(SaveLoader), nameof(SaveLoader.SetActiveSaveFilePath))]
        private static class SaveCompleted
        {
            /// <summary>验证本次保存走到了写盘成功分支。</summary>
            private static void Postfix(string path)
            {
                if (savingPath != null && path == savingPath) saved = true;
                if (Bridge?.replay.log.Session != null)
                {
                    try
                    {
                        ReplayGame.Tick();
                        Bridge.replay.log.Flush(true);
                    }
                    catch (Exception e) { UnityEngine.Debug.LogWarning("[Lila.OniMcp] Replay flush: " + e.Message); }
                }
            }
        }

        /// <summary>与退出流程共享写盘确认。</summary>
        internal static void SaveCurrent(Game game)
        {
            try
            {
                savingPath = SaveLoader.GetActiveSaveFilePath();
                if (!game.CanSave() || !System.IO.File.Exists(savingPath))
                    throw new InvalidOperationException("Save unavailable or Save As required");
                saved = false;
                SaveLoader.Instance.Save(savingPath);
                if (!saved || new System.IO.FileInfo(savingPath).Length == 0)
                    throw new InvalidOperationException("Save not confirmed");
            }
            finally { savingPath = null; }
        }

        /// <summary>沿用桌面退出的保存路径，缺少目标或写盘失败时保留暂停的游戏。</summary>
        private static void SaveAndExit(Game game)
        {
            try
            {
                SaveCurrent(game);
                UnityEngine.Debug.Log("[Lila.OniMcp] Save confirmed, exiting. focused=" + Application.isFocused);
                App.Quit();
            }
            catch (Exception error)
            {
                server.load.Reset("failed");
                UnityEngine.Debug.LogWarning("[Lila.OniMcp] Exit cancelled: " + error);
            }
        }

        /// <summary>卸载存档时立即丢弃旧数据。</summary>
        [HarmonyPatch(typeof(Game), "DestroyInstances")]
        private static class ClearGame
        {
            /// <summary>在游戏销毁单例之前清空快照。</summary>
            private static void Prefix()
            {
                if (server == null) return;
                server.latest = null;
                SandboxCommands.Reset();
                ProductionMeter.Reset();
                ConduitMeter.Reset("unload");
                PipeMeter.Reset();
                RailMeter.Reset();
                DropletMeter.Reset();
                SteamMeter.Reset();
                EnergyMeter.Reset();
                ShearMeter.Reset();
                CoralMeter.Reset();
                TimerObserver.Reset();
                CropMeter.Reset("unload");
                RollbackGame.Clear();
                PauseNotice.Clear();
                StockMonitor.Clear();
                ShortagePlanning.Clear();
                DashboardInventory.Clear();
                ChatWindow.Reset();
                crew = new CrewSignals();
                CrewAudit.Reset();
                colony = new ColonySignals();
                server.bridge.Clear();
                server.load.Reset("starting");
                samples = 0;
                nextSample = 0;
            }
        }
    }
}
