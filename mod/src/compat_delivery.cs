using System;
using System.Reflection;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>通过固定反射接口读取和修改 No Manual Delivery 的单体建筑设置。</summary>
    internal static class CompatDelivery
    {
        private const string MOD_COMPONENT = "NoManualDelivery.Automatable2";

        internal static object Read(Assembly mod, JObject args)
        {
            McpInput.Only(args, "group", "world", "x", "y", "layer", "id", "direction");
            if (args["group"] != null && McpInput.Text(args, "group") != "manual_delivery")
                throw new ArgumentException("group must be manual_delivery");
            Target target = Find(mod, args);
            return Snapshot(target);
        }

        internal static object Apply(Assembly mod, JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "layer", "id", "direction", "allowManual", "hold");
            McpInput.Int(args, "id", 1, int.MaxValue);
            McpInput.Text(args, "layer");
            string direction = McpInput.Text(args, "direction");
            if (direction != "store" && direction != "pickup")
                throw new ArgumentException("direction must be store or pickup");
            if (args["allowManual"]?.Type != JTokenType.Boolean)
                throw new ArgumentException("allowManual must be boolean");

            Target target = Find(mod, args);
            if (target.Direction == "store" ? !target.StoreSupported : !target.PickupSupported)
                throw new InvalidOperationException("Manual delivery setting is not supported by this building");
            bool allowManual = (bool)args["allowManual"];
            bool current = target.Direction == "store" ? !target.OnlyAutomationStore() : !target.OnlyAutomationPickup();
            bool held = target.Direction == "store" ? target.HoldStore() : target.HoldPickup();
            if (args["hold"] != null && args["hold"].Type != JTokenType.Boolean)
                throw new ArgumentException("hold must be boolean");
            bool hold = (bool?)args["hold"] ?? (allowManual && held);
            if (hold && !allowManual) throw new ArgumentException("hold requires allowManual=true");
            if (current != allowManual || held != hold)
            {
                target.SetManual(allowManual, hold);
                if (hold != (direction == "store" ? target.HoldStore() : target.HoldPickup()))
                {
                    target.SetManual(current, held);
                    throw new InvalidOperationException("Hold mode is disabled in the mod settings");
                }
            }

            JObject result = Snapshot(target);
            if ((bool)result["allowManual"] != allowManual)
                throw new InvalidOperationException("No Manual Delivery setting did not persist after readback");
            result["changed"] = current != allowManual || held != hold;
            result["verified"] = true;
            return result;
        }

        private static Target Find(Assembly mod, JObject args)
        {
            if (mod == null) throw new ArgumentNullException(nameof(mod));
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int? id = args["id"] == null ? (int?)null : McpInput.Int(args, "id", 1, int.MaxValue);
            string direction = args["direction"] == null ? null : McpInput.Text(args, "direction");
            if (direction != null && direction != "store" && direction != "pickup")
                throw new ArgumentException("direction must be store or pickup");
            if (ClusterManager.Instance == null || ClusterManager.Instance.activeWorldId != world)
                throw new ArgumentException("Expected the requested active world");

            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world)
                throw new ArgumentException("Expected a visible cell in the active world");
            ObjectLayer? requestedLayer = args["layer"] == null ? (ObjectLayer?)null : ParseLayer(McpInput.Text(args, "layer"));
            GameObject go = null;
            ObjectLayer layer = ObjectLayer.Building;
            for (int index = 0; index < (int)ObjectLayer.NumLayers; index++)
            {
                ObjectLayer candidateLayer = (ObjectLayer)index;
                if (requestedLayer.HasValue && candidateLayer != requestedLayer.Value) continue;
                GameObject candidate = Grid.Objects[cell, index];
                if (candidate == null || !candidate.activeInHierarchy || candidate.GetComponent<Building>() == null) continue;
                KPrefabID candidateId = candidate.GetComponent<KPrefabID>();
                if (id.HasValue && (candidateId == null || candidateId.InstanceID != id.Value)) continue;
                if (go != null && go != candidate) throw new ArgumentException("Multiple buildings found; specify layer and id");
                go = candidate;
                layer = candidateLayer;
            }
            if (go == null || !go.activeInHierarchy || go.GetComponent<Building>() == null ||
                go.GetComponent<BuildingComplete>() == null || go.GetComponent<BuildingUnderConstruction>() != null)
                throw new ArgumentException("No completed active building at the requested location and layer");
            KPrefabID prefab = go.GetComponent<KPrefabID>();
            if (prefab == null || (id.HasValue && prefab.InstanceID != id.Value))
                throw new ArgumentException("id does not match the building at the requested location");

            Type componentType = mod.GetType(MOD_COMPONENT, throwOnError: false, ignoreCase: false);
            if (componentType == null) throw new InvalidOperationException("No Manual Delivery component type is unavailable");
            Component component = go.GetComponent(componentType);
            if (component == null) throw new ArgumentException("The building has no No Manual Delivery settings");
            PropertyInfo show = componentType.GetProperty("ShowInUI", BindingFlags.Instance | BindingFlags.Public);
            FieldInfo storeField = componentType.GetField("allowStoreInUI", BindingFlags.Instance | BindingFlags.Public);
            FieldInfo pickupField = componentType.GetField("allowPikupInUI", BindingFlags.Instance | BindingFlags.Public);
            if (show == null || storeField == null || pickupField == null || !(bool)show.GetValue(component))
                throw new InvalidOperationException("No Manual Delivery settings are unavailable on this building");

            return new Target(world, x, y, layer, prefab.InstanceID, direction, componentType, component,
                (bool)storeField.GetValue(component), (bool)pickupField.GetValue(component));
        }

        private static JObject Snapshot(Target target)
        {
            bool storeSupported = target.StoreSupported;
            bool pickupSupported = target.PickupSupported;
            var result = new JObject
            {
                ["world"] = target.World,
                ["x"] = target.X,
                ["y"] = target.Y,
                ["layer"] = target.Layer.ToString(),
                ["id"] = target.Id,
                ["group"] = "manual_delivery",
                ["holdStore"] = storeSupported && target.HoldStore(),
                ["holdPickup"] = pickupSupported && target.HoldPickup(),
                ["storeSupported"] = storeSupported,
                ["allowManualStore"] = storeSupported ? (JToken)new JValue(!target.OnlyAutomationStore()) : JValue.CreateNull(),
                ["pickupSupported"] = pickupSupported,
                ["allowManualPickup"] = pickupSupported ? (JToken)new JValue(!target.OnlyAutomationPickup()) : JValue.CreateNull()
            };
            if (target.Direction != null)
            {
                bool supported = target.Direction == "store" ? storeSupported : pickupSupported;
                if (!supported) throw new InvalidOperationException("Manual delivery setting is not supported by this building");
                result["direction"] = target.Direction;
                result["supported"] = true;
                result["allowManual"] = target.Direction == "store" ? (bool)result["allowManualStore"] : (bool)result["allowManualPickup"];
            }
            return result;
        }

        private static ObjectLayer ParseLayer(string value)
        {
            if (!Enum.TryParse(value, out ObjectLayer layer) || layer.ToString() != value ||
                (int)layer < 0 || layer >= ObjectLayer.NumLayers)
                throw new ArgumentException("Invalid ObjectLayer: " + value);
            return layer;
        }

        private sealed class Target
        {
            internal readonly int World, X, Y, Id;
            internal readonly ObjectLayer Layer;
            internal readonly string Direction;
            internal readonly bool StoreSupported, PickupSupported;
            private readonly Type type;
            private readonly Component component;

            internal Target(int world, int x, int y, ObjectLayer layer, int id, string direction, Type type, Component component,
                bool storeSupported, bool pickupSupported)
            { World = world; X = x; Y = y; Layer = layer; Id = id; Direction = direction; this.type = type; this.component = component;
              StoreSupported = storeSupported; PickupSupported = pickupSupported; }

            internal bool HoldStore() => (bool)Invoke("GetAutomationHoldStore");
            internal bool HoldPickup() => (bool)Invoke("GetAutomationHoldPikup");
            internal bool OnlyAutomationStore() => (bool)Invoke("GetAutomationOnly");
            internal bool OnlyAutomationPickup() => (bool)Invoke("GetAutomationPikup");
            internal void SetManual(bool allow, bool hold) =>
                Invoke(Direction == "store" ? "SetAutomationStore" : "SetAutomationPikup",
                    new[] { typeof(bool), typeof(bool) }, !allow, hold);

            private object Invoke(string name) => Invoke(name, Type.EmptyTypes);
            private object Invoke(string name, Type[] signature, params object[] values)
            {
                MethodInfo method = type.GetMethod(name, BindingFlags.Instance | BindingFlags.Public, null, signature, null);
                if (method == null) throw new MissingMethodException(MOD_COMPONENT, name);
                return method.Invoke(component, values);
            }
        }
    }
}
