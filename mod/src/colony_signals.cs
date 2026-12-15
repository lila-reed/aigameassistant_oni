using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using Opinion = ColonyDiagnostic.DiagnosticResult.Opinion;

namespace Lila.OniMcp
{
    /// <summary>只读游戏已有诊断、通知和小型组件集合，不遍历地图，不读取战争迷雾。</summary>
    internal sealed class ColonySignals
    {
        private const double NEWS_SECONDS = 180;
        private static readonly FieldInfo Notifications = AccessTools.Field(typeof(NotificationManager), "notifications");
        private bool initialized;
        private readonly HashSet<string> known = new HashSet<string>();
        private readonly Dictionary<string, JObject> news = new Dictionary<string, JObject>();

        /// <summary>首次加载记录基线，忽略早已发现的泉和已完成的科技。</summary>
        private void Discovery(string type, string subject, string text, JObject data, double now)
        {
            string key = type + "/" + subject;
            if (!known.Add(key) || !initialized) return;
            news.Add(key, new JObject { ["type"] = type, ["subject"] = subject, ["text"] = text, ["data"] = data, ["at"] = now });
        }

        private static void Diagnostic<T>(int world, string type, string text, Action<string, string, string, JObject> emit) where T : ColonyDiagnostic
        {
            var util = ColonyDiagnosticUtility.Instance;
            if (util == null) return;
            T diagnostic;
            try { diagnostic = util.GetDiagnostic<T>(world); }
            catch (KeyNotFoundException) { return; } // 新世界的诊断可能还未构造。
            if (diagnostic == null) return;
            var result = diagnostic.LatestResult;
            if (result.opinion == Opinion.Unset || result.opinion > Opinion.Concern) return;
            string subject = "world:" + world;
            var data = new JObject { ["world"] = world, ["opinion"] = result.opinion.ToString() };
            var target = result.clickThroughTarget?.second;
            if (target != null)
            {
                int cell = Grid.PosToCell(target);
                if (Grid.IsValidCell(cell))
                {
                    var pos = Grid.CellToXY(cell);
                    data["x"] = pos.x;
                    data["y"] = pos.y;
                }
                var dupe = target.GetComponent<MinionIdentity>();
                if (dupe != null)
                {
                    data["name"] = dupe.GetProperName();
                    data["id"] = dupe.GetComponent<KPrefabID>().InstanceID;
                    if (type == "trapped") subject = "dupe:" + (int)data["id"];
                }
            }
            emit(type, subject, text, data);
        }

        /// <summary>殖民地报告的生成量与消耗量，以 kg 计。区分上周期与本周期的部分样本。</summary>
        internal static JObject Oxygen()
        {
            var reports = ReportManager.Instance;
            var previous = reports?.YesterdaysReport?.GetEntry(ReportManager.ReportType.OxygenCreated);
            var current = reports?.TodaysReport?.GetEntry(ReportManager.ReportType.OxygenCreated);
            return JObject.FromObject(new
            {
                previous = previous == null ? null : new { produced = previous.Positive, consumed = Math.Abs(previous.Negative), net = previous.Net },
                current = current == null ? null : new { produced = current.Positive, consumed = Math.Abs(current.Negative), net = current.Net }
            });
        }

        /// <summary>从游戏的当前通知聚合过载与损坏。使用本机构建的本地化常量。</summary>
        private static void Damage(Action<string, string, string, JObject> emit)
        {
            if (NotificationManager.Instance == null || !(Notifications?.GetValue(NotificationManager.Instance) is List<Notification> list)) return;
            foreach (var notification in list)
            {
                if (notification == null) continue;
                bool power = notification.titleText == STRINGS.MISC.NOTIFICATIONS.CIRCUIT_OVERLOADED.NAME.ToString();
                if (!power && notification.titleText != STRINGS.MISC.NOTIFICATIONS.BROKENMACHINE.NAME.ToString()) continue;
                var focus = notification.clickFocus;
                if (focus == null && notification.Notifier != null) focus = notification.Notifier.transform;
                int cell = focus == null ? -1 : Grid.PosToCell(focus.position);
                var data = new JObject();
                if (Grid.IsValidCell(cell))
                {
                    var xy = Grid.CellToXY(cell);
                    data["world"] = Grid.WorldIdx[cell];
                    data["x"] = xy.x;
                    data["y"] = xy.y;
                }
                emit(power ? "power_overload" : "building_damage", "cell:" + cell, power ? "电路过载" : "建筑损坏", data);
            }
        }

        /// <summary>仅跟踪实际淹没对象，不依赖通知是否被抑制或合并。切档时随 ColonySignals 销毁。</summary>
        private readonly HashSet<Floodable> flooded = new HashSet<Floodable>();

        /// <summary>原生液体变化或对象清理时同步索引，采样无需扫描全图。</summary>
        internal void TrackFlood(Floodable building, bool active)
        {
            if (active) flooded.Add(building);
            else flooded.Remove(building);
        }

        /// <summary>以原生建筑身份区分同格的不同设备，仅报告已揭示的格子。</summary>
        private void BuildingState(Action<string, string, string, JObject> emit)
        {
            void Report(UnityEngine.Component entity, string type, string summary)
            {
                if (entity == null) return;
                int cell = Grid.PosToCell(entity.transform.position);
                if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell)) return;
                var prefab = entity.GetComponent<KPrefabID>();
                if (prefab == null) return;
                var xy = Grid.CellToXY(cell);
                emit(type, "building:" + prefab.InstanceID, summary, new JObject {
                    ["id"] = prefab.InstanceID, ["prefab"] = prefab.PrefabID().Name,
                    ["world"] = Grid.WorldIdx[cell], ["x"] = xy.x, ["y"] = xy.y
                });
            }
            foreach (var item in Components.EntombedBuildings.Items)
                Report(item,"building_buried","建筑掩埋");
            foreach (var item in flooded)
                if (item != null && item.IsFlooded) Report(item,"building_flooded","建筑淹没");
        }

        /// <summary>仿生电量采用游戏原生告警阈值，疾病只计实际感染。</summary>
        private static void DuplicantSignals(Action<string, string, string, JObject> emit)
        {
            foreach (var dupe in Components.LiveMinionIdentities.Items)
            {
                if (dupe == null || dupe.IsNullOrDestroyed()) continue;
                int cell = Grid.PosToCell(dupe.transform.position);
                if (!Grid.IsValidCell(cell)) continue;
                int world = Grid.WorldIdx[cell];
                int id = dupe.GetComponent<KPrefabID>().InstanceID;
                var data = new JObject { ["world"] = world, ["id"] = id, ["name"] = dupe.GetProperName() };
                var pos = Grid.CellToXY(cell);
                data["x"] = pos.x; data["y"] = pos.y;
                if (dupe.modifiers?.sicknesses?.IsInfected() == true)
                    emit("duplicant_sick", "dupe:" + id, dupe.GetProperName() + " 生病", (JObject)data.DeepClone());
                var battery = dupe.GetSMI<BionicBatteryMonitor.Instance>();
                if (battery != null && BionicBatteryMonitor.ChargeIsBelowNotificationThreshold(battery))
                {
                    data["charge"] = battery.CurrentCharge;
                    emit("bionic_power_critical", "dupe:" + id, dupe.GetProperName() + " 仿生电力危急", data);
                }
            }
        }

        internal void Sample(Action<string, string, string, JObject> emit)
        {
            var cluster = ClusterManager.Instance;
            if (cluster == null || GameClock.Instance == null) return;
            double now = GameClock.Instance.GetTimeAsDouble();
            if (Immigration.Instance != null && Immigration.Instance.ImmigrantsAvailable)
                emit("print_ready", "pod", "打印舱就绪", new JObject());
            Damage(emit);
            BuildingState(emit);
            DuplicantSignals(emit);
            foreach (var craft in Components.Clustercrafts.Items)
            {
                if (craft == null || craft.IsNullOrDestroyed() || craft.GetStableOrbitAsteroid() == null) continue;
                var data = new JObject { ["name"] = craft.Name, ["status"] = craft.Status.ToString() };
                emit("rocket_in_orbit", "rocket:" + craft.GetComponent<KPrefabID>().InstanceID, craft.Name + " 已进入稳定环轨", data);
            }
            foreach (int worldId in cluster.GetWorldIDsSorted())
            {
                var world = cluster.GetWorld(worldId);
                if (world == null || !world.IsDiscovered) continue;
                Diagnostic<TrappedDuplicantDiagnostic>(worldId, "trapped", "复制人被困", emit);
                Diagnostic<FoodDiagnostic>(worldId, "low_food", "食物储备不足", emit);
                Diagnostic<ToiletDiagnostic>(worldId, "toilets_insufficient", "厕所不够用", emit);
                Diagnostic<BedDiagnostic>(worldId, "beds_insufficient", "床位不足", emit);
                Diagnostic<MeteorDiagnostic>(worldId, "meteor_shower", "流星雨", emit);
            }
            foreach (var tech in Db.Get().Techs.resources)
                if (tech.IsComplete()) Discovery("research_complete", "tech:" + tech.Id, "研究完成 " + tech.Name, new JObject { ["techId"] = tech.Id }, now);
            foreach (int worldId in Components.Geysers.GetWorldsIds())
            {
                var world = cluster.GetWorld(worldId);
                if (world == null || !world.IsDiscovered) continue;
                foreach (var geyser in Components.Geysers.GetItems(worldId))
                {
                    if (geyser == null) continue;
                    int cell = Grid.PosToCell(geyser.transform.position);
                    if (!Grid.IsValidCell(cell) || !Grid.IsVisible(cell)) continue;
                    var pos = Grid.CellToXY(cell);
                    var prefab = geyser.GetComponent<KPrefabID>();
                    string subject = "geyser:" + worldId + ":" + cell;
                    string name = geyser.GetProperName();
                    var data = new JObject { ["world"] = worldId, ["x"] = pos.x, ["y"] = pos.y, ["prefab"] = prefab.PrefabID().Name };
                    Discovery("geyser_found", subject, "发现" + name, data, now);
                    if (geyser.GetComponent<Studyable>()?.Studied == true)
                        Discovery("geyser_analyzed", subject, name + " 分析完成", data, now);
                }
            }
            initialized = true;
            foreach (var key in new List<string>(news.Keys))
            {
                var item = news[key];
                if (now - (double)item["at"] >= NEWS_SECONDS) news.Remove(key);
                else emit((string)item["type"], (string)item["subject"], (string)item["text"], (JObject)item["data"]);
            }
        }
    }
}
