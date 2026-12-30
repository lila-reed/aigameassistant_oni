using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>Reads and toggles the native SuitMarker vacancy-traversal user-menu option.</summary>
    internal static class SuitMarkerSettings
    {
        private const string ENABLE_CALLBACK = "OnEnableTraverseIfUnequipAvailable";
        private const string DISABLE_CALLBACK = "OnDisableTraverseIfUnequipAvailable";
        private const string NATIVE_OPTION = "OnlyTraverseIfUnequipAvailable";

        /// <summary>Read a visible completed native SuitMarker and its attached continuous locker row.</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y");
            return Snapshot(FindTarget(query, null));
        }

        /// <summary>Set the native menu option through the callback installed in the player's user menu.</summary>
        internal static JObject Set(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "id", "requireVacancy");
            int id = McpInput.Int(args, "id", 1, int.MaxValue);
            if (args["requireVacancy"]?.Type != JTokenType.Boolean)
                throw new ArgumentException("requireVacancy must be a boolean");

            MarkerTarget target = FindTarget(args, id);
            bool requested = (bool)args["requireVacancy"];
            bool before = ReadNativeOption(target.Marker);
            if (before != requested)
            {
                InvokeNativeUserMenuCallback(target.Marker, requested ? ENABLE_CALLBACK : DISABLE_CALLBACK);
                bool afterCallback = ReadNativeOption(target.Marker);
                if (afterCallback != requested)
                    throw new InvalidOperationException("Native SuitMarker user-menu option did not retain the requested state");
            }

            JObject result = Snapshot(target);
            result["changed"] = before != requested;
            result["previousRequireVacancy"] = before;
            if ((bool)result["requireVacancy"] != requested)
                throw new InvalidOperationException("SuitMarker setting readback did not match the request");
            return result;
        }

        private static MarkerTarget FindTarget(JObject args, int? expectedId)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            if (world != ClusterManager.Instance.activeWorldId || !Grid.IsWorldValidCell(cell) ||
                !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world)
                throw new ArgumentException("Expected a visible cell in the active world");

            GameObject go = Grid.Objects[cell, (int)ObjectLayer.Building];
            SuitMarker marker = go == null ? null : go.GetComponent<SuitMarker>();
            if (go == null || !go.activeInHierarchy || go.GetComponent<Building>() == null ||
                go.GetComponent<BuildingComplete>() == null || go.GetComponent<BuildingUnderConstruction>() != null ||
                go.GetComponent<KPrefabID>()?.PrefabTag.Name != SuitMarkerConfig.ID ||
                marker == null || go.GetComponent<Rotatable>() == null)
                throw new ArgumentException("Expected a completed native SuitMarker at the visible target cell");

            KPrefabID prefab = go.GetComponent<KPrefabID>();
            if (expectedId.HasValue && prefab.InstanceID != expectedId.Value)
                throw new ArgumentException("SuitMarker id does not match the visible target");

            int anchor = Grid.PosToCell(go);
            for (int dy = 0; dy < 3; dy++)
            {
                int tile = Grid.OffsetCell(anchor, 0, dy);
                if (!Grid.IsValidCell(tile) || !Grid.IsWorldValidCell(tile) || !Grid.IsVisible(tile) ||
                    Grid.WorldIdx[tile] != world || Grid.Objects[tile, (int)ObjectLayer.Building] != go)
                    throw new ArgumentException("Expected the complete SuitMarker footprint to be visible in the active world");
            }

            return new MarkerTarget(cell, anchor, world, go, marker, prefab);
        }

        private static bool ReadNativeOption(SuitMarker marker)
        {
            PropertyInfo property = AccessTools.Property(typeof(SuitMarker), NATIVE_OPTION);
            if (property == null || property.PropertyType != typeof(bool) || property.GetGetMethod(true) == null)
                throw new MissingMemberException(typeof(SuitMarker).FullName, NATIVE_OPTION);
            return (bool)property.GetValue(marker, null);
        }

        private static void InvokeNativeUserMenuCallback(SuitMarker marker, string callbackName)
        {
            MethodInfo callback = AccessTools.Method(typeof(SuitMarker), callbackName, Type.EmptyTypes);
            if (callback == null || callback.ReturnType != typeof(void) || callback.IsStatic)
                throw new MissingMethodException(typeof(SuitMarker).FullName, callbackName);

            // SuitMarker.OnRefreshUserMenu places this exact callback on the native KIconButtonMenu action.
            // Invoke only that callback, preserving its native Grid.SuitMarker flag update and status refresh.
            callback.Invoke(marker, null);
        }

        private static JObject Snapshot(MarkerTarget target)
        {
            bool rotated = target.GameObject.GetComponent<Rotatable>().IsRotated;
            Orientation orientation = target.GameObject.GetComponent<Rotatable>().GetOrientation();
            Grid.CellToXY(target.AnchorCell, out int anchorX, out int anchorY);
            bool suitEastward = anchorX < Grid.WidthInCells - 1
                ? target.Marker.DoesTraversalDirectionRequireSuit(target.AnchorCell, Grid.OffsetCell(target.AnchorCell, 1, 0))
                : !rotated;
            var lockers = new List<SuitLocker>();
            target.Marker.GetAttachedLockers(lockers);
            var lockerRows = new JArray();
            foreach (SuitLocker locker in lockers)
            {
                if (locker == null) continue;
                GameObject lockerObject = locker.gameObject;
                int lockerCell = Grid.PosToCell(lockerObject);
                if (!Grid.IsValidCell(lockerCell) || !Grid.IsWorldValidCell(lockerCell) ||
                    !Grid.IsVisible(lockerCell) || Grid.WorldIdx[lockerCell] != target.World) continue;
                Grid.CellToXY(lockerCell, out int lockerX, out int lockerY);
                KPrefabID lockerPrefab = lockerObject.GetComponent<KPrefabID>();
                lockerRows.Add(new JObject
                {
                    ["id"] = lockerPrefab == null ? -1 : lockerPrefab.InstanceID,
                    ["x"] = lockerX,
                    ["y"] = lockerY,
                    ["active"] = lockerObject.activeInHierarchy,
                    ["complete"] = lockerObject.GetComponent<BuildingComplete>() != null &&
                                    lockerObject.GetComponent<BuildingUnderConstruction>() == null
                });
            }

            Grid.CellToXY(target.Cell, out int x, out int y);
            bool requireVacancy = ReadNativeOption(target.Marker);
            Operational operational = target.GameObject.GetComponent<Operational>();
            return new JObject
            {
                ["group"] = "suit_marker_settings",
                ["kind"] = "suit_marker",
                ["id"] = target.Prefab.InstanceID,
                ["prefab"] = target.Prefab.PrefabTag.Name,
                ["world"] = target.World,
                ["x"] = x,
                ["y"] = y,
                ["anchorX"] = anchorX,
                ["anchorY"] = anchorY,
                ["layer"] = ObjectLayer.Building.ToString(),
                ["orientation"] = orientation.ToString(),
                ["rotated"] = rotated,
                ["operational"] = operational != null && operational.IsOperational,
                ["lockerSide"] = rotated ? "east" : "west",
                ["suitOnEastwardCrossing"] = suitEastward,
                ["equipDirection"] = suitEastward ? "east" : "west",
                ["unequipDirection"] = suitEastward ? "west" : "east",
                ["requireVacancy"] = requireVacancy,
                ["connectedLockerCount"] = lockerRows.Count,
                ["connectedLockerCountMeaning"] = "Visible lockers from native SuitMarker.GetAttachedLockers. The continuous row on the orientation-selected side excludes lockers whose native enabled flag is off.",
                ["connectedLockers"] = lockerRows
            };
        }

        private sealed class MarkerTarget
        {
            internal MarkerTarget(int cell, int anchorCell, int world, GameObject gameObject,
                SuitMarker marker, KPrefabID prefab)
            {
                Cell = cell;
                AnchorCell = anchorCell;
                World = world;
                GameObject = gameObject;
                Marker = marker;
                Prefab = prefab;
            }

            internal int Cell { get; }
            internal int AnchorCell { get; }
            internal int World { get; }
            internal GameObject GameObject { get; }
            internal SuitMarker Marker { get; }
            internal KPrefabID Prefab { get; }
        }
    }
}
