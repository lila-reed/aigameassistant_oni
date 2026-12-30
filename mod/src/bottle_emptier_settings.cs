using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>检查普通空瓶器，按原生用户菜单回调切换手压泵取水许可。</summary>
    internal static class BottleEmptierSettings
    {
        internal static JObject Read(JObject query)
        {
            if (query == null) throw new ArgumentNullException(nameof(query));
            McpInput.Only(query, "group", "world", "x", "y");
            Target target = Find(query, requireId: false);
            return Snapshot(target);
        }

        /// <summary>调用原生用户菜单按钮绑定的回调，按当前状态实现幂等许可切换。</summary>
        internal static JObject Set(JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "world", "x", "y", "id", "allowManualPump");
            if (args["allowManualPump"]?.Type != JTokenType.Boolean)
                throw new ArgumentException("allowManualPump must be a boolean");
            Target target = Find(args, requireId: true);
            bool requested = (bool)args["allowManualPump"];
            bool changed = target.Component.allowManualPumpingStationFetching != requested;
            if (changed)
            {
                if (target.Component.smi == null)
                    throw new InvalidOperationException("BottleEmptier native state machine is not ready");
                MethodInfo nativeToggle = NativeManualPumpToggle();
                nativeToggle.Invoke(target.Component, null);
                if (target.Component.allowManualPumpingStationFetching != requested)
                    throw new InvalidOperationException("Native BottleEmptier menu callback did not persist the requested setting");
            }

            JObject result = Snapshot(target);
            result["changed"] = changed;
            result["requestedAllowManualPump"] = requested;
            return result;
        }

        private static MethodInfo NativeManualPumpToggle()
        {
            MethodInfo method = typeof(BottleEmptier).GetMethod("OnChangeAllowManualPumpingStationFetching",
                BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.DeclaredOnly);
            if (method == null || method.IsStatic || !method.IsPrivate || method.ReturnType != typeof(void) ||
                method.GetParameters().Length != 0 || method.DeclaringType != typeof(BottleEmptier))
                throw new InvalidOperationException("U60 native BottleEmptier menu toggle signature is unavailable");
            MethodInfo menuRefresh = typeof(BottleEmptier).GetMethod("OnRefreshUserMenu",
                BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.DeclaredOnly);
            ParameterInfo[] menuArgs = menuRefresh == null ? new ParameterInfo[0] : menuRefresh.GetParameters();
            if (menuRefresh == null || menuRefresh.IsStatic || !menuRefresh.IsPrivate ||
                menuRefresh.ReturnType != typeof(void) || menuArgs.Length != 1 || menuArgs[0].ParameterType != typeof(object))
                throw new InvalidOperationException("U60 native BottleEmptier user-menu callback is unavailable");
            return method;
        }

        private static Target Find(JObject args, bool requireId)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            ClusterManager cluster = ClusterManager.Instance;
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world ||
                cluster == null || cluster.activeWorldId != world)
                throw new InvalidOperationException("Expected a visible cell in the active world");

            GameObject go = Grid.Objects[cell, (int)ObjectLayer.Building];
            BottleEmptier emptier = go == null ? null : go.GetComponent<BottleEmptier>();
            KPrefabID prefab = go == null ? null : go.GetComponent<KPrefabID>();
            if (go == null || !go.activeInHierarchy || emptier == null || emptier.isGasEmptier ||
                prefab == null || prefab.PrefabTag.Name != "BottleEmptier" ||
                go.GetComponent<Building>() == null || go.GetComponent<BuildingComplete>() == null ||
                go.GetComponent<BuildingUnderConstruction>() != null)
                throw new InvalidOperationException("Expected a completed ordinary BottleEmptier");
            if (requireId && prefab.InstanceID != McpInput.Int(args, "id", 1, int.MaxValue))
                throw new InvalidOperationException("BottleEmptier id does not match the requested instance");

            HashSet<int> footprint = FindFootprint(go, cell);
            if (footprint.Count != 3 || footprint.Any(c => !Grid.IsWorldValidCell(c) || Grid.WorldIdx[c] != world || !Grid.IsVisible(c)))
                throw new InvalidOperationException("The entire BottleEmptier footprint must be visible in the active world");

            TreeFilterable filter = go.GetComponent<TreeFilterable>();
            Storage storage = filter == null ? null : filter.GetFilterStorage();
            Rotatable rotatable = go.GetComponent<Rotatable>();
            Operational operational = go.GetComponent<Operational>();
            if (filter == null || storage == null || rotatable == null || operational == null)
                throw new InvalidOperationException("BottleEmptier native filter, storage, rotation, or operational state is unavailable");
            return new Target(world, cell, go, prefab, emptier, filter, storage, rotatable, operational);
        }

        private static HashSet<int> FindFootprint(GameObject target, int nearCell)
        {
            Grid.CellToXY(nearCell, out int x, out int y);
            var cells = new HashSet<int>();
            for (int scanY = Math.Max(0, y - 2); scanY <= Math.Min(Grid.HeightInCells - 1, y + 2); scanY++)
            {
                int cell = Grid.XYToCell(x, scanY);
                if (Grid.IsValidCell(cell) && Grid.Objects[cell, (int)ObjectLayer.Building] == target)
                    cells.Add(cell);
            }
            return cells;
        }

        private static JObject Snapshot(Target target)
        {
            Grid.CellToXY(target.Cell, out int x, out int y);
            bool flipped = target.Rotatable.GetOrientation() == Orientation.FlipH;
            Storage storage = target.Storage;
            var storedItems = new JArray();
            foreach (GameObject item in storage.items)
            {
                if (item == null) continue;
                KPrefabID itemId = item.GetComponent<KPrefabID>();
                PrimaryElement primary = item.GetComponent<PrimaryElement>();
                storedItems.Add(new JObject
                {
                    ["id"] = itemId == null ? JValue.CreateNull() : new JValue(itemId.InstanceID),
                    ["prefab"] = itemId == null ? JValue.CreateNull() : new JValue(itemId.PrefabTag.Name),
                    ["element"] = primary == null ? JValue.CreateNull() : new JValue(primary.Element.id.ToString()),
                    ["massKg"] = primary == null ? JValue.CreateNull() : new JValue(primary.Mass)
                });
            }

            int? outputCell = PredictOutputCell(target.GameObject, flipped, target.World);
            bool outputVisible = outputCell.HasValue;
            bool emptying = target.Component.smi != null && target.Component.smi.IsInsideState(target.Component.smi.sm.emptying);
            JObject result = new JObject
            {
                ["group"] = "bottle_emptier_settings",
                ["world"] = target.World,
                ["x"] = x,
                ["y"] = y,
                ["id"] = target.Prefab.InstanceID,
                ["prefab"] = target.Prefab.PrefabTag.Name,
                ["orientation"] = target.Rotatable.GetOrientation().ToString(),
                ["mirrored"] = flipped,
                ["acceptedTags"] = new JArray(target.Filter.AcceptedTags.OrderBy(tag => tag.Name, StringComparer.Ordinal).Select(tag => tag.Name)),
                ["fetchTags"] = new JArray(target.Filter.GetTags().OrderBy(tag => tag.Name, StringComparer.Ordinal).Select(tag => tag.Name)),
                ["allowManualPump"] = target.Component.allowManualPumpingStationFetching,
                ["emit"] = target.Component.emit,
                ["operational"] = target.Operational.IsOperational,
                ["emptying"] = emptying,
                ["canEmit"] = target.Component.emit && target.Operational.IsOperational && storage.ExactMassStored() > 0f,
                ["capacityKg"] = storage.capacityKg,
                ["amountStoredKg"] = storage.ExactMassStored(),
                ["storedItems"] = storedItems,
                ["outputValid"] = outputVisible,
                ["outputVisible"] = outputVisible
            };
            // Do not reveal the predicted cell, coordinate, or element when it lies outside the visible active world.
            if (outputVisible)
            {
                Grid.CellToXY(outputCell.Value, out int outputX, out int outputY);
                result["outputX"] = outputX;
                result["outputY"] = outputY;
            }
            else
            {
                result["outputX"] = JValue.CreateNull();
                result["outputY"] = JValue.CreateNull();
            }
            return result;
        }

        private static int? PredictOutputCell(GameObject gameObject, bool flipped, int world)
        {
            Vector3 position = gameObject.transform.GetPosition();
            position.y += 1.8f;
            position.x += flipped ? -0.2f : 0.2f;
            int cell = Grid.PosToCell(position) + (flipped ? -1 : 1);
            if (!VisibleInWorld(cell, world)) return null;
            if (Grid.Solid[cell])
            {
                cell += flipped ? 1 : -1;
                if (!VisibleInWorld(cell, world)) return null;
            }
            return cell;
        }

        private static bool VisibleInWorld(int cell, int world) => Grid.IsValidCell(cell) &&
            Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell] == world && Grid.IsVisible(cell);

        private sealed class Target
        {
            internal int World { get; }
            internal int Cell { get; }
            internal GameObject GameObject { get; }
            internal KPrefabID Prefab { get; }
            internal BottleEmptier Component { get; }
            internal TreeFilterable Filter { get; }
            internal Storage Storage { get; }
            internal Rotatable Rotatable { get; }
            internal Operational Operational { get; }

            internal Target(int world, int cell, GameObject gameObject, KPrefabID prefab, BottleEmptier component,
                TreeFilterable filter, Storage storage, Rotatable rotatable, Operational operational)
            {
                World = world;
                Cell = cell;
                GameObject = gameObject;
                Prefab = prefab;
                Component = component;
                Filter = filter;
                Storage = storage;
                Rotatable = rotatable;
                Operational = operational;
            }
        }
    }
}
