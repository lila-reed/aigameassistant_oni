using System;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>Reads and places or cancels ordinary native mop orders without consuming liquid directly.</summary>
    internal static class MopOrders
    {
        private const string GroupId = "mop_status";
        private static readonly System.Reflection.MethodInfo Drag = HarmonyLib.AccessTools.Method(typeof(MopTool), "OnDragTool", new[] { typeof(int), typeof(int) });

        /// <summary>Returns liquid, floor, existing mop marker and normal Mop-tool eligibility at one cell.</summary>
        internal static JObject Read(JObject query)
        {
            Target target = GetTarget(query, true);
            return Snapshot(target, null);
        }

        /// <summary>Requests or cancels one normal Mop placer mark using the game's native placer and cancel event.</summary>
        internal static JObject Apply(JObject args, bool mark)
        {
            Target target = GetTarget(args, false);
            if (mark) Place(target);
            else Cancel(target);
            return Snapshot(target, mark ? "mark" : "cancel");
        }

        /// <summary>Validates the requested active-world visible cell before reading or changing it.</summary>
        private static Target GetTarget(JObject args, bool reading)
        {
            if (args == null) throw new ArgumentNullException("args");
            if (reading) McpInput.Only(args, "group", "world", "x", "y");
            else McpInput.Only(args, "world", "x", "y");
            if (reading && McpInput.Text(args, "group") != GroupId)
                throw new ArgumentException("group must be " + GroupId);

            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            ClusterManager cluster = ClusterManager.Instance;
            if (cluster == null || cluster.activeWorld == null || cluster.activeWorldId != world ||
                !Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell))
                throw new ArgumentException("Target must be a visible cell in the active world");
            return new Target { World = world, X = x, Y = y, Cell = cell };
        }

        /// <summary>Applies the same cell and liquid guards as MopTool, then creates a native MopPlacer.</summary>
        private static void Place(Target target)
        {
            JObject state = Snapshot(target, null);
            // 调用工具本身，不手动插入图层。禁止原生调试分支直接吸走格内液体。
            if (DebugHandler.InstantBuildMode || Drag == null || MopTool.Instance == null || ToolMenu.Instance?.PriorityScreen == null)
                throw new InvalidOperationException("Ordinary Mop tool unavailable");
            if (!(bool)state["nativeCanMark"])
                throw new InvalidOperationException("Cannot mark for mopping: " + (string)state["rejectionReason"]);
            Drag.Invoke(MopTool.Instance, new object[] { target.Cell, 0 });
            if (!IsMopPlacer(Grid.Objects[target.Cell, (int)ObjectLayer.MopPlacer]))
                throw new InvalidOperationException("Mop tool did not create a marker");
        }

        /// <summary>Cancels only an exact MopPlacer through the native Cancellable event.</summary>
        private static void Cancel(Target target)
        {
            GameObject placer = Grid.Objects[target.Cell, (int)ObjectLayer.MopPlacer];
            if (!IsMopPlacer(placer)) throw new InvalidOperationException("No native mop mark exists at this cell");
            if (placer.GetComponent<Cancellable>() == null)
                throw new InvalidOperationException("Native mop mark does not expose the cancel action");
            EventExtensions.Trigger(placer, (int)GameHashes.Cancel, null);
        }

        /// <summary>Builds a compact status response and exposes the exact native tool eligibility checks.</summary>
        private static JObject Snapshot(Target target, string action)
        {
            Element element = Grid.Element[target.Cell];
            float mass = Grid.Mass[target.Cell];
            int below = Grid.CellBelow(target.Cell);
            bool hasSolidFloor = Grid.IsValidCell(below) && Grid.Solid[below];
            GameObject mopLayerObject = Grid.Objects[target.Cell, (int)ObjectLayer.MopPlacer];
            bool isMopMarked = IsMopPlacer(mopLayerObject);
            bool liquid = element != null && element.IsLiquid;
            bool notSolid = !Grid.Solid[target.Cell];
            bool withinMopMass = mass <= MopTool.maxMopAmt;
            bool mopLayerFree = mopLayerObject == null;
            bool canMark = liquid && notSolid && hasSolidFloor && withinMopMass && mopLayerFree && !DebugHandler.InstantBuildMode;
            string rejection = canMark ? null : RejectionReason(liquid, notSolid, hasSolidFloor, withinMopMass, mopLayerFree, isMopMarked);
            bool canCancel = isMopMarked && mopLayerObject.GetComponent<Cancellable>() != null;

            KPrefabID markerPrefab = mopLayerObject == null ? null : mopLayerObject.GetComponent<KPrefabID>();
            Prioritizable priority = mopLayerObject == null ? null : mopLayerObject.GetComponent<Prioritizable>();
            PrioritySetting? currentPriority = priority == null ? (PrioritySetting?)null : priority.GetMasterPriority();
            var response = new JObject
            {
                ["group"] = GroupId,
                ["world"] = target.World,
                ["x"] = target.X,
                ["y"] = target.Y,
                ["element"] = element == null ? (JToken)JValue.CreateNull() : new JValue(element.id.ToString()),
                ["liquid"] = liquid,
                ["liquidMassKg"] = liquid ? (JToken)new JValue(mass) : JValue.CreateNull(),
                ["temperatureK"] = Grid.Temperature[target.Cell],
                ["diseaseIndex"] = Grid.DiseaseIdx[target.Cell],
                ["diseaseCount"] = Grid.DiseaseCount[target.Cell],
                ["hasSolidFloorBelow"] = hasSolidFloor,
                ["mopLayerFree"] = mopLayerFree,
                ["isMopMarked"] = isMopMarked,
                ["nativeCanCancel"] = canCancel,
                ["markerId"] = isMopMarked && markerPrefab != null ? (JToken)new JValue(markerPrefab.InstanceID) : JValue.CreateNull(),
                ["markerPriorityClass"] = isMopMarked && currentPriority.HasValue ? (JToken)new JValue(currentPriority.Value.priority_class.ToString()) : JValue.CreateNull(),
                ["markerPriorityValue"] = isMopMarked && currentPriority.HasValue ? (JToken)new JValue(currentPriority.Value.priority_value) : JValue.CreateNull(),
                ["maximumMopMassKg"] = MopTool.maxMopAmt,
                ["nativeCanMark"] = canMark,
                ["rejectionReason"] = rejection,
                ["nativeBehavior"] = "MopTool.OnDragTool and GameHashes.Cancel",
                ["scope"] = "single visible cell in active world"
            };
            if (action != null) response["action"] = action;
            return response;
        }

        /// <summary>Determines whether a building-layer occupant is the native mop marker, not merely Moppable.</summary>
        private static bool IsMopPlacer(GameObject gameObject)
        {
            KPrefabID prefab = gameObject == null ? null : gameObject.GetComponent<KPrefabID>();
            return prefab != null && prefab.PrefabTag.Name == MopPlacerConfig.ID &&
                gameObject.GetComponent<Moppable>() != null && gameObject.GetComponent<Cancellable>() != null;
        }

        /// <summary>Explains the first reason the native Mop tool would reject a new mark.</summary>
        private static string RejectionReason(bool liquid, bool notSolid, bool hasFloor, bool withinMass,
            bool mopLayerFree, bool isMopMarked)
        {
            if (!notSolid) return "cell_is_solid";
            if (!mopLayerFree) return isMopMarked ? "already_mop_marked" : "mop_layer_occupied";
            if (!liquid) return "cell_is_not_liquid";
            if (!hasFloor) return "no_solid_floor_below";
            if (!withinMass) return "liquid_mass_exceeds_native_limit";
            return "native_tool_rejected";
        }

        /// <summary>Validated target coordinates.</summary>
        private sealed class Target
        {
            internal int World;
            internal int X;
            internal int Y;
            internal int Cell;
        }
    }
}
