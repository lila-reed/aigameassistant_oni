using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;

using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>按地图坐标查询游戏原生房间判定和建筑运行状态。</summary>
    internal static class RoomAnalysis
    {
        /// <summary>查询指定世界坐标的房间、面积与房间加成判定。</summary>
        public static JObject Room(JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "group", "world", "x", "y");
            int worldId = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells-1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells-1);
            WorldContainer world = ClusterManager.Instance == null ? null : ClusterManager.Instance.GetWorld(worldId);
            if (world == null) throw new ArgumentException("未知世界编号: " + worldId);
            if (ClusterManager.Instance.activeWorld != world)
                throw new InvalidOperationException("房间探测器只缓存当前活动世界的房间，请切换到目标世界后查询");
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != worldId || !Grid.IsVisible(cell)) throw new ArgumentOutOfRangeException("x/y", "坐标超出地图范围");
            RoomProber prober = Game.Instance == null ? null : Game.Instance.roomProber;
            CavityInfo cavity = prober == null ? null : prober.GetCavityForCell(cell);
            if (cavity == null) return new JObject { ["group"] = "room", ["world"] = worldId, ["x"] = x, ["y"] = y, ["found"] = false, ["roomType"] = "无房间", ["area"] = 0 };
            Room room = cavity.room;
            RoomType type = room == null ? null : room.roomType;
            var result = new JObject { ["group"] = "room", ["world"] = worldId, ["x"] = x, ["y"] = y,
                ["found"] = true, ["roomType"] = type == null ? "中性房间" : type.Name,
                ["roomTypeId"] = type == null ? "" : type.Id, ["area"] = cavity.NumCells,
                ["minX"] = cavity.minX, ["minY"] = cavity.minY, ["maxX"] = cavity.maxX, ["maxY"] = cavity.maxY,
                ["buildingCount"] = cavity.buildings.Count, ["plantCount"] = cavity.plants.Count,
                ["creatureCount"] = cavity.creatures.Count, ["effects"] = new JArray() };
            if (type != null)
            {
                result["roomEffect"] = type.Name;
                result["roomEffectDescription"] = type.description ?? "";
                result["roomBonus"] = type.effect ?? "";
                result["effects"] = new JArray(type.effects ?? new string[0]);
            }
            return result;
        }

        /// <summary>读取格子上的已建建筑及组件提供的真实工作、库存和电力数据。</summary>
        public static JObject Machine(JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "group", "world", "x", "y");
            int worldId = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells-1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells-1);
            WorldContainer world = ClusterManager.Instance == null ? null : ClusterManager.Instance.GetWorld(worldId);
            if (world == null) throw new ArgumentException("未知世界编号: " + worldId);
            if (ClusterManager.Instance.activeWorld != world) throw new InvalidOperationException("建筑查询仅支持当前活动世界");
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != worldId || !Grid.IsVisible(cell)) throw new ArgumentOutOfRangeException("x/y", "坐标超出地图范围");
            GameObject go = null;
            GameObject candidate = Grid.Objects[cell, (int)ObjectLayer.Building] ?? Grid.Objects[cell, (int)ObjectLayer.FoundationTile];
            if (candidate != null && candidate.GetComponent<BuildingComplete>() != null) go = candidate;
            if (go == null) return new JObject { ["group"] = "machine", ["world"] = worldId, ["x"] = x, ["y"] = y, ["found"] = false, ["working"] = false, ["alerts"] = new JArray("该坐标没有已建成的建筑") };
            var output = new JObject { ["group"] = "machine", ["world"] = worldId, ["x"] = x, ["y"] = y, ["found"] = true,
                ["name"] = go.GetProperName(), ["prefabId"] = go.GetComponent<KPrefabID>() == null ? "" : go.GetComponent<KPrefabID>().PrefabID().Name,
                ["working"] = false, ["alerts"] = new JArray(), ["inventory"] = new JArray() };
            Operational operational = go.GetComponent<Operational>();
            if (operational != null)
            {
                output["operational"] = operational.IsOperational;
                output["active"] = operational.IsActive;
                output["working"] = operational.IsOperational && operational.IsActive;
                if (!operational.IsOperational) ((JArray)output["alerts"]).Add("建筑当前不可运行（可能缺电、缺料或被禁用）");
            }
            AddComponentFields(go, output);
            foreach (Storage storage in go.GetComponents<Storage>())
                foreach (GameObject item in storage.items)
                {
                    PrimaryElement pe = item == null ? null : item.GetComponent<PrimaryElement>();
                    if (pe != null) ((JArray)output["inventory"]).Add(new JObject { ["element"] = pe.Element.id.ToString(), ["prefab"] = item.PrefabID().Name, ["massKg"] = pe.Mass, ["temperatureK"] = pe.Temperature, ["diseaseCount"] = pe.DiseaseCount });
                }
            return output;
        }

        /// <summary>使用原生相通区域压力检查。私有属性在其他版本可能不存在，未知不当作过压。</summary>
        private static readonly PropertyInfo PressureCheck = typeof(Electrolyzer).GetProperty(
            "RoomForPressure", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);

        /// <summary>记录可见建筑的即时运行条件。出气口可用不等于已经排出气体，仍须核对累计量。</summary>
        private static void AddOperatingConditions(GameObject go, JObject fields)
        {
            var operational = go.GetComponent<Operational>();
            if (operational != null && operational.Flags != null)
                fields["falseFlags"] = new JArray(operational.Flags.Where(v => !v.Value)
                    .Select(v => v.Key.Name).OrderBy(name => name, StringComparer.Ordinal));
            var element = go.GetComponent<PrimaryElement>();
            if (element != null) fields["buildingTemperatureK"] = element.Temperature;
            var thermal = go.GetComponent<Overheatable>();
            if (thermal != null) fields["overheatTemperatureK"] = thermal.OverheatTemperature;

            var electrolyzer = go.GetComponent<Electrolyzer>();
            if (electrolyzer != null)
            {
                fields["maxPressureMassKg"] = electrolyzer.maxMass;
                fields["roomForPressure"] = JValue.CreateNull();
                if (PressureCheck != null && PressureCheck.PropertyType == typeof(bool))
                {
                    try { fields["roomForPressure"] = (bool)PressureCheck.GetValue(electrolyzer, null); }
                    catch (TargetInvocationException) { fields["pressureCheckUnavailable"] = true; }
                    catch (MemberAccessException) { fields["pressureCheckUnavailable"] = true; }
                }
            }
            var vent = go.GetComponent<Vent>();
            if (vent != null)
            {
                fields["ventConnected"] = vent.IsConnected();
                fields["ventState"] = vent.GetEndPointState().ToString();
                fields["ventBlocked"] = vent.IsBlocked;
                fields["ventOverpressureMassKg"] = vent.overpressureMass;
            }
        }

        /// <summary>抽取常见机器组件的运行计时、功率与产出字段。</summary>
        private static void AddComponentFields(GameObject go, JObject output)
        {
            var fields = new JObject();
            output["details"] = fields;
            AddOperatingConditions(go, fields);
            // 只报告实际设备方向和原生就绪状态；不据此认定某个路人已完成洗手。
            var sanitizer = go.GetComponent<HandSanitizer>();
            if (sanitizer != null)
            {
                fields["washDirection"] = go.GetComponent<DirectionControl>()?.allowedDirection.ToString();
                fields["washReady"] = sanitizer.smi?.IsReady();
                fields["washOutputFull"] = sanitizer.smi?.OutputFull();
                fields["massKgPerUse"] = sanitizer.massConsumedPerUse;
                fields["washInput"] = sanitizer.consumedElement.ToString();
                fields["washOutput"] = sanitizer.outputElement.ToString();
                fields["diseaseRemovalCount"] = sanitizer.diseaseRemovalCount;
                fields["alwaysUse"] = sanitizer.alwaysUse;
                fields["canSanitizeStorage"] = sanitizer.canSanitizeStorage;
                fields["canSanitizeSuit"] = sanitizer.canSanitizeSuit;
            }
            // Operational 只表示运行条件。旱厕满载后仍可能为 true，要核对原生可用标签及清理工作。
            var toilet = go.GetComponent<Toilet>();
            if (toilet != null && toilet.smi != null)
            {
                var machine = toilet.smi;
                fields["toiletUsable"] = toilet.IsUsable();
                fields["usesRemaining"] = machine.GetFlushesRemaining();
                fields["usesMax"] = toilet.maxFlushes;
                fields["needsDirt"] = machine.RequiresDirtDelivery();
                fields["cleanChorePending"] = machine.cleanChore != null;
                fields["isClogged"] = machine.IsCloggedWithGunk;
                if (!toilet.IsUsable()) ((JArray)output["alerts"]).Add("旱厕当前不可使用，请检查剩余次数、清理与补料");
            }
            var consumer = go.GetComponent<EnergyConsumer>();
            if (consumer != null)
            {
                fields["powered"] = consumer.IsPowered;
                fields["connected"] = consumer.IsConnected;
                fields["wattsUsed"] = consumer.WattsUsed;
                if (!consumer.IsPowered) ((JArray)output["alerts"]).Add("未供电");
            }
            var battery = go.GetComponent<Battery>();
            if (battery != null)
            {
                fields["joules"] = battery.JoulesAvailable;
                fields["capacityJ"] = battery.Capacity;
            }
            var generator = go.GetComponent<Generator>();
            if (generator != null) fields["producing"] = generator.IsProducingPower();
            var converter = go.GetComponent<ElementConverter>();
            if (converter != null)
            {
                fields["inputs"] = JArray.FromObject(converter.consumedElements.Select(e => new {
                    tag=e.Tag.Name, ratedKgPerSec=e.MassConsumptionRate, averageKgPerSec=e.Rate }));
                fields["outputs"] = JArray.FromObject(converter.outputElements.Select(e => new {
                    element=e.elementHash.ToString(), ratedKgPerSec=e.massGenerationRate, averageKgPerSec=e.Rate }));
            }
        }
    }
}
