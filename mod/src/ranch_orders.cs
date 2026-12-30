using System;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按明确实例编号下达原生捕捉或攻击标记，不选择目标或直接伤害动物。</summary>
    internal static class RanchOrders
    {
        /// <summary>只读回报当前可见 Hatch 动物的原生捕捉与攻击标记。</summary>
        internal static JObject Read(JObject query)
        {
            if (query == null) throw new ArgumentNullException(nameof(query));
            McpInput.Only(query, "group", "world", "id");
            if (McpInput.Text(query, "group") != "ranch_order") throw new ArgumentException("Expected group ranch_order");
            int world = McpInput.Int(query, "world", 0, int.MaxValue);
            int id = McpInput.Int(query, "id", 1, int.MaxValue);
            var target = Resolve(world, id);
            return Snapshot(target, world, id);
        }

        /// <summary>按实例编号改变单只动物的原生标记；调用方负责主线程和操作权限。</summary>
        internal static JObject Execute(string action, JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "id", "world");
            int world = McpInput.Int(args, "world", 0, int.MaxValue);
            int id = McpInput.Int(args, "id", 1, int.MaxValue);
            var target = Resolve(world, id);

            switch (action)
            {
                case "capture":
                    var capturable = target.GetComponent<Capturable>();
                    if (capturable == null || !capturable.IsCapturable())
                        throw new InvalidOperationException("Hatch is not currently capturable");
                    capturable.MarkForCapture(true);
                    break;
                case "cancel_capture":
                    var captureOrder = target.GetComponent<Capturable>();
                    if (captureOrder == null) throw new InvalidOperationException("Hatch has no native capture component");
                    captureOrder.MarkForCapture(false);
                    break;
                case "attack":
                    var alignment = target.GetComponent<FactionAlignment>();
                    if (!CanAttack(target, alignment))
                        throw new InvalidOperationException("Hatch is not currently attackable");
                    alignment.SetPlayerTargeted(true);
                    var priority = target.GetComponent<Prioritizable>();
                    if (priority != null) priority.SetMasterPriority(new PrioritySetting(PriorityScreen.PriorityClass.basic, 5));
                    break;
                case "cancel_attack":
                    var attackOrder = target.GetComponent<FactionAlignment>();
                    if (attackOrder == null) throw new InvalidOperationException("Hatch has no native attack component");
                    attackOrder.SetPlayerTargeted(false);
                    break;
                default:
                    throw new ArgumentException("Unknown ranch order: " + action, nameof(action));
            }

            var result = Snapshot(Resolve(world, id), world, id);
            result["action"] = action;
            return result;
        }

        /// <summary>只允许活动世界中已揭示、当前可见、未收纳的 Hatch 个体。</summary>
        private static UnityEngine.GameObject Resolve(int world, int id)
        {
            if (ClusterManager.Instance == null || ClusterManager.Instance.activeWorldId != world)
                throw new InvalidOperationException("Ranch order requires the active world");
            var page = EntityData.Read("critters", 0, 200, id);
            var row = (page["items"] as JArray)?.OfType<JObject>().SingleOrDefault(item => (int?)item["id"] == id);
            if (row == null || (int?)row["world"] != world)
                throw new InvalidOperationException("Hatch is not visible in the active world");

            var identity = Components.Brains.Items
                .Where(brain => brain != null && brain.GetComponent<KPrefabID>()?.InstanceID == id)
                .Select(brain => brain.gameObject)
                .SingleOrDefault();
            if (identity == null || identity.GetComponent<MinionIdentity>() != null ||
                identity.HasTag(GameTags.Egg) || identity.HasTag(GameTags.Dead) ||
                identity.GetComponent<Health>()?.IsDefeated() == true)
                throw new InvalidOperationException("Target is not a live critter");
            var creature = identity.GetComponent<CreatureBrain>();
            if (creature == null || creature.species != GameTags.Creatures.Species.HatchSpecies)
                throw new InvalidOperationException("Only Hatch species are allowed");

            int cell = Grid.PosToCell(identity);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world ||
                ClusterManager.Instance.GetWorld(world)?.IsDiscovered != true || identity.HasTag(GameTags.Entombed))
                throw new InvalidOperationException("Target is not exposed and visible in the active world");
            var pickup = identity.GetComponent<Pickupable>();
            if (pickup != null && (pickup.storage != null || !BuriedMarkers.IsExposed(pickup, cell)))
                throw new InvalidOperationException("Stored or buried critters are not eligible");
            if (identity.HasTag(GameTags.Stored) || identity.HasTag(GameTags.Creatures.Bagged))
                throw new InvalidOperationException("Stored or bagged critters are not eligible");
            return identity;
        }

        private static bool CanAttack(UnityEngine.GameObject target, FactionAlignment alignment)
        {
            return alignment != null && alignment.Alignment != FactionManager.FactionID.Duplicant &&
                alignment.IsAlignmentActive() && alignment.canBePlayerTargeted &&
                FactionManager.Instance.GetDisposition(FactionManager.FactionID.Duplicant, alignment.Alignment) != FactionManager.Disposition.Assist &&
                AttackableBase.IsTargetable(target);
        }

        private static JObject Snapshot(UnityEngine.GameObject target, int world, int id)
        {
            var key = target.GetComponent<KPrefabID>();
            int cell = Grid.PosToCell(target);
            Grid.CellToXY(cell, out int x, out int y);
            var capturable = target.GetComponent<Capturable>();
            var alignment = target.GetComponent<FactionAlignment>();
            bool captureMarked = capturable != null && capturable.IsMarkedForCapture;
            bool attackMarked = alignment != null && alignment.IsPlayerTargeted();
            return new JObject
            {
                ["group"] = "ranch_order", ["id"] = id, ["world"] = world,
                ["x"] = x, ["y"] = y, ["prefab"] = key?.PrefabTag.Name,
                ["name"] = target.GetProperName(),
                ["captureMarked"] = captureMarked, ["attackMarked"] = attackMarked,
                ["canCapture"] = capturable != null && capturable.IsCapturable(),
                ["canAttack"] = CanAttack(target, alignment)
            };
        }
    }
}
