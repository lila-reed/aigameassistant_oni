using System;
using System.Collections.Generic;
using System.Reflection;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只读取同世界内已揭示的控制器、作业坞和原生登记目标。不创建工作、不切换控制器。</summary>
    internal static class RemoteWorkReport
    {
        private static readonly FieldInfo Providers = typeof(RemoteWorkerDock).GetField("providers",
            BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);

        private static bool Visible(int cell, int world) => Grid.IsWorldValidCell(cell) &&
            Grid.WorldIdx[cell] == world && Grid.IsVisible(cell);

        private static JObject Position(int c)
        {
            Grid.CellToXY(c, out int x, out int y);
            return new JObject { ["x"] = x, ["y"] = y };
        }

        /// <summary>与游戏侧栏一致设置 FutureDock。不可通过蓝图保存跨世界的绝对坐标。</summary>
        internal static bool Assign(GameObject go, int world, JToken setting)
        {
            var terminal = go.GetComponent<RemoteWorkTerminal>();
            var speed = SpeedControlScreen.Instance;
            RemoteWorkerDock FindDock(int x, int y)
            {
                int cell = Grid.XYToCell(x, y);
                if (!Visible(cell, world) || world != ClusterManager.Instance.activeWorldId) return null;
                var building = Grid.Objects[cell, (int)ObjectLayer.Building];
                if (building == null || !building.activeInHierarchy || building.GetComponent<BuildingComplete>() == null ||
                    building.GetComponent<BuildingUnderConstruction>() != null) return null;
                var dock = building.GetComponent<RemoteWorkerDock>();
                if (dock == null || !Visible(Grid.PosToCell(dock), world)) return null;
                return Components.RemoteWorkerDocks.GetItems(world).Contains(dock) ? dock : null;
            }
            bool Busy()
            {
                var op = go.GetComponent<Operational>();
                if (terminal.GetWorker() != null || (op != null && op.IsActive)) return true;
                var current = terminal.CurrentDock;
                if (current == null) return false;
                var worker = current.RemoteWorker;
                return worker != null && (worker.ActivelyControlled || worker.ActivelyWorking || worker.HasChoreQueued());
            }
            return RemoteWorkSelection.Apply(setting, speed != null && speed.IsPaused, Grid.WidthInCells,
                Grid.HeightInCells, FindDock, () => terminal.FutureDock, Busy, dock => terminal.FutureDock = dock);
        }

        internal static void Add(GameObject go, int world, JObject fields)
        {
            var terminal = go.GetComponent<RemoteWorkTerminal>();
            if (terminal != null)
            {
                var current = terminal.CurrentDock;
                var info = new JObject
                {
                    ["assigned"] = current != null,
                    ["hasOperator"] = terminal.GetWorker() != null
                };
                fields["remoteController"] = info;
                if (current != null && Visible(Grid.PosToCell(current), world))
                    info["dock"] = Position(Grid.PosToCell(current));
                var next = terminal.FutureDock;
                if (next != null && next != current && Visible(Grid.PosToCell(next), world))
                    info["pendingDock"] = Position(Grid.PosToCell(next));
            }

            var dock = go.GetComponent<RemoteWorkerDock>();
            if (dock == null) return;
            int cell = Grid.PosToCell(dock);
            if (!Visible(cell, world)) return;
            var summary = new JObject
            {
                ["hasWorker"] = dock.HasWorker(),
                ["hasOperator"] = dock.GetActiveTerminalWorker() != null,
                ["workRange"] = RemoteWorkerDockConfig.WORK_RANGE,
                ["oilCapacityKg"] = RemoteWorkerDockConfig.LUBRICANT_CAPACITY_KG
            };
            fields["remoteDock"] = summary;
            var bin = go.GetComponent<Storage>();
            if (bin != null) summary["oilKg"] = bin.GetMassAvailable(GameTags.LubricatingOil);
            var worker = dock.RemoteWorker;
            if (worker != null && (worker.Docked || Visible(Grid.PosToCell(worker), world)))
            {
                var robot = new JObject
                {
                    ["docked"] = worker.Docked, ["available"] = worker.Available,
                    ["controlled"] = worker.ActivelyControlled, ["working"] = worker.ActivelyWorking,
                    ["queued"] = worker.HasChoreQueued()
                };
                summary["worker"] = robot;
                if (!worker.Docked) robot["position"] = Position(Grid.PosToCell(worker));
                var oil = worker.GetComponent<RemoteWorkerOilMonitor>();
                var waste = worker.GetComponent<RemoteWorkerGunkMonitor>();
                var battery = worker.GetComponent<RemoteWorkerCapacitor>();
                if (oil != null) robot["oilKg"] = oil.Oil;
                if (waste != null) robot["gunkKg"] = waste.Gunk;
                if (battery != null)
                {
                    robot["chargeJ"] = battery.Charge;
                    robot["lowPower"] = battery.IsLowPower;
                }
            }

            // 取游戏已经筛过的候选，避免把普通建筑、同层的仓库或远处的机器当作可操作目标。
            if (!(Providers?.GetValue(dock) is List<IRemoteDockWorkTarget> list)) return;
            var items = new JArray();
            summary["visibleTargets"] = items;
            Grid.CellToXY(cell, out int dockX, out int dockY);
            bool InBounds(int x, int y) => x >= 0 && x < Grid.WidthInCells && y >= 0 && y < Grid.HeightInCells;
            var seen = new Dictionary<(int, int), JObject>();
            foreach (var candidate in list)
            {
                if (!(candidate is Component component) || component == null) continue;
                int at = Grid.PosToCell(component.gameObject);
                if (!Visible(at, world)) continue;
                var work = candidate.Approachable;
                if (work == null) continue;
                int target = work.GetCell();
                if (!Visible(target, world)) continue;
                // 游戏读档时可多次登记同一工作点。不同实例或同一实例的不同工作点仍分别列出。
                if (!RemoteWorkPath.CountRegistration(seen, component.gameObject.GetInstanceID(), target, out var point)) continue;
                Grid.CellToXY(target, out int x, out int y);
                var path = RemoteWorkPath.Inspect(dockX, dockY, x, y, RemoteWorkerDockConfig.WORK_RANGE,
                    (i, k) => InBounds(i, k) && Visible(Grid.XYToCell(i, k), world),
                    (i, k) => Grid.Solid[Grid.XYToCell(i, k)],
                    (i, k) => Grid.Foundation[Grid.XYToCell(i, k)]);
                point.Merge(Position(at));
                point["prefab"] = component.GetComponent<KPrefabID>()?.PrefabID().Name;
                point["workCell"] = Position(target);
                point["path"] = path;
                items.Add(point);
            }
        }
    }
}
