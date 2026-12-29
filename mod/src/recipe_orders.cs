using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>读取和修改原生 ComplexFabricator 配方工单队列。</summary>
    internal static class RecipeOrders
    {
        private const string GROUP_ID = "recipe_orders";

        /// <summary>读取指定已完工生产设施的全部原生配方、队列数量和进行中的工单。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "layer");
            if (McpInput.Text(query, "group") != GROUP_ID) throw new ArgumentException("group must be " + GROUP_ID);
            return Snapshot(FindFabricator(query));
        }

        /// <summary>使用游戏队列 API 设置指定配方数量；零表示取消剩余工单，负一表示无限。</summary>
        internal static JObject Set(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "layer", "recipeId", "count");
            FabricatorTarget target = FindFabricator(args);
            string recipeId = McpInput.Text(args, "recipeId");
            int count = McpInput.Int(args, "count", ComplexFabricator.QUEUE_INFINITE, ComplexFabricator.MAX_QUEUE_SIZE);
            if (count < 0 && count != ComplexFabricator.QUEUE_INFINITE)
                throw new ArgumentOutOfRangeException("count", "count must be 0..MAX_QUEUE_SIZE or QUEUE_INFINITE (-1)");

            ComplexRecipe recipe = target.Fabricator.GetRecipes().FirstOrDefault(item => item != null && item.id == recipeId);
            if (recipe == null) throw new ArgumentException("Recipe is not supported by this facility: " + recipeId);
            int current = target.Fabricator.GetRecipeQueueCount(recipe);
            if (count != 0 && !Queueable(target.Fabricator, recipe, current))
                throw new InvalidOperationException("Recipe cannot be queued through the normal recipe screen: " + string.Join(", ", QueueBlockReasons(target.Fabricator, recipe)));

            target.Fabricator.SetRecipeQueueCount(recipe, count);
            int actual = target.Fabricator.GetRecipeQueueCount(recipe);
            if (actual != count) throw new InvalidOperationException("Native recipe queue count did not persist");
            JObject result = Snapshot(target);
            result["updatedRecipeId"] = recipe.id;
            result["updatedCount"] = actual;
            return result;
        }

        /// <summary>只定位可见活动世界中唯一已完工 ComplexFabricator。</summary>
        private static FabricatorTarget FindFabricator(JObject args)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world || world != ClusterManager.Instance.activeWorldId)
                throw new ArgumentException("Expected a visible cell in the active world");

            var candidates = new List<FabricatorTarget>();
            if (args["layer"] != null)
            {
                AddCandidate(candidates, cell, ParseLayer(McpInput.Text(args, "layer")));
            }
            else
            {
                for (int index = 0; index < (int)ObjectLayer.NumLayers; index++) AddCandidate(candidates, cell, (ObjectLayer)index);
            }
            if (candidates.Count == 0) throw new ArgumentException("No completed production facility at the target cell");
            if (candidates.Count > 1) throw new ArgumentException("Multiple production facilities found; specify layer");
            return candidates[0];
        }

        /// <summary>要求目标对象是当前格图层上已完工的原生复杂制造设施。</summary>
        private static void AddCandidate(List<FabricatorTarget> candidates, int cell, ObjectLayer layer)
        {
            GameObject gameObject = Grid.Objects[cell, (int)layer];
            if (gameObject == null || !gameObject.activeInHierarchy || gameObject.GetComponent<BuildingComplete>() == null ||
                gameObject.GetComponent<BuildingUnderConstruction>() != null || gameObject.GetComponent<Building>() == null) return;
            ComplexFabricator fabricator = gameObject.GetComponent<ComplexFabricator>();
            if (fabricator == null || fabricator.GetRecipes() == null || fabricator.GetRecipes().Length == 0 ||
                fabricator.inStorage == null || fabricator.buildStorage == null) return;
            // 生产设施也可能出现在 WireConnectors，不能把同一对象算成两台设备。
            if (candidates.Any(item => item.GameObject == gameObject)) return;
            candidates.Add(new FabricatorTarget(cell, layer, gameObject, fabricator));
        }

        /// <summary>返回当前设备队列、运行状态以及可用和受阻的本机配方。</summary>
        private static JObject Snapshot(FabricatorTarget target)
        {
            ComplexFabricator fabricator = target.Fabricator;
            KPrefabID prefab = target.GameObject.GetComponent<KPrefabID>();
            Grid.CellToXY(target.Cell, out int x, out int y);
            Operational operational = target.GameObject.GetComponent<Operational>();
            ComplexRecipe working = fabricator.CurrentWorkingOrder;
            string perk = target.GameObject.GetComponent<Building>()?.Def?.RequiredSkillPerkID;
            var recipes = new JArray(fabricator.GetRecipes().Select(recipe => ToRecipeRecord(fabricator, recipe, working)));
            var result = new JObject
            {
                ["id"] = prefab == null ? -1 : prefab.InstanceID,
                ["prefab"] = prefab == null ? target.GameObject.name : prefab.PrefabTag.Name,
                ["world"] = Grid.WorldIdx[target.Cell],
                ["x"] = x,
                ["y"] = y,
                ["layer"] = target.Layer.ToString(),
                ["recipeCount"] = recipes.Count,
                ["requiredSkillPerkId"] = perk,
                ["skillAvailableInWorld"] = string.IsNullOrEmpty(perk) ||
                    MinionResume.AnyMinionHasPerk(perk, Grid.WorldIdx[target.Cell]),
                ["recipes"] = recipes,
                ["working"] = working != null,
                ["currentRecipeId"] = working == null ? (JToken)JValue.CreateNull() : new JValue(working.id),
                ["currentRecipeName"] = working == null ? (JToken)JValue.CreateNull() : new JValue(working.GetUIName(includeAmounts: false)),
                ["orderProgress"] = fabricator.OrderProgress,
                ["hasAnyOrder"] = fabricator.HasAnyOrder,
                ["waitingForWorker"] = fabricator.WaitingForWorker,
                ["duplicantOperated"] = fabricator.duplicantOperated
            };
            if (operational != null)
            {
                result["operational"] = operational.IsOperational;
                result["active"] = operational.IsActive;
            }
            return result;
        }

        /// <summary>序列化一个真实原生配方及该设备当前登记的工单数量。</summary>
        private static JObject ToRecipeRecord(ComplexFabricator fabricator, ComplexRecipe recipe, ComplexRecipe working)
        {
            int count = fabricator.GetRecipeQueueCount(recipe);
            int remaining = count == ComplexFabricator.QUEUE_INFINITE ? ComplexFabricator.QUEUE_INFINITE : Math.Max(0, count - (working != null && working.id == recipe.id ? 1 : 0));
            var blockedBy = QueueBlockReasons(fabricator, recipe);
            var record = new JObject
            {
                ["id"] = recipe.id,
                ["name"] = recipe.GetUIName(includeAmounts: false),
                ["categoryId"] = recipe.recipeCategoryID,
                ["seconds"] = recipe.time,
                ["requiredTech"] = string.IsNullOrEmpty(recipe.requiredTech) ? (JToken)JValue.CreateNull() : new JValue(recipe.requiredTech),
                ["requiredTechUnlocked"] = recipe.IsRequiredTechOrPOIUnlocked(),
                ["ingredients"] = Elements(recipe.ingredients),
                ["outputs"] = Elements(recipe.results),
                ["fabricators"] = new JArray(recipe.fabricators == null ? new string[0] : recipe.fabricators.Select(tag => tag.Name)),
                ["count"] = count,
                ["remainingCount"] = remaining,
                ["inProgress"] = working != null && working.id == recipe.id,
                ["canQueue"] = count != 0 || blockedBy.Count == 0,
                ["blockedBy"] = new JArray(blockedBy)
            };
            if (fabricator is LiquidCooledRefinery refinery)
            {
                double? heat = RefinerySnapshot.Estimate(refinery, recipe);
                record["coolantHeatKDTU"] = heat.HasValue ? new JValue(heat.Value) : JValue.CreateNull();
            }
            return record;
        }

        /// <summary>序列化配方的原生物料标签和单次工单质量。</summary>
        private static JArray Elements(ComplexRecipe.RecipeElement[] elements)
        {
            if (elements == null) return new JArray();
            return new JArray(elements.Select(element => new JObject
            {
                ["id"] = element.material.Name,
                ["name"] = element.material.ProperName(),
                ["amountKg"] = element.amount,
                ["temperatureOperation"] = element.temperatureOperation.ToString(),
                ["doNotConsume"] = element.doNotConsume
            }));
        }

        /// <summary>按常规制造界面的解锁与发现条件判断指定配方能否新增到队列。</summary>
        private static bool Queueable(ComplexFabricator fabricator, ComplexRecipe recipe, int currentCount) =>
            currentCount != 0 || QueueBlockReasons(fabricator, recipe).Count == 0;

        /// <summary>返回非作弊配方队列操作的限制原因。</summary>
        private static List<string> QueueBlockReasons(ComplexFabricator fabricator, ComplexRecipe recipe)
        {
            var reasons = new List<string>();
            if (recipe.IsAnyProductDeprecated()) reasons.Add("deprecated_product");

            bool allDiscovered = recipe.ingredients.All(ingredient => DiscoveredResources.Instance.IsDiscovered(ingredient.material));
            bool anyDiscovered = recipe.ingredients.Any(ingredient => DiscoveredResources.Instance.IsDiscovered(ingredient.material));
            if (recipe.RequiresTechUnlock())
            {
                Tech tech = Db.Get().Techs.Get(recipe.requiredTech);
                bool techAvailable = recipe.IsRequiredTechOrPOIUnlocked() || (tech != null && tech.ArePrerequisitesComplete());
                if (!techAvailable) reasons.Add("technology_prerequisite_incomplete");
                if (recipe.RequiresAllIngredientsDiscovered && !allDiscovered) reasons.Add("ingredients_undiscovered");
            }
            else if (recipe.RequiresAllIngredientsDiscovered)
            {
                if (!allDiscovered) reasons.Add("ingredients_undiscovered");
            }
            else if (!anyDiscovered && !HasAnyRecipeRequirements(fabricator, recipe))
            {
                reasons.Add("ingredients_undiscovered_or_unavailable");
            }
            return reasons;
        }

        /// <summary>匹配原生配方界面，仅检查库存，不改变库存或生成物品。</summary>
        private static bool HasAnyRecipeRequirements(ComplexFabricator fabricator, ComplexRecipe recipe)
        {
            WorldContainer world = fabricator.GetMyWorld();
            if (world == null || world.worldInventory == null) return false;
            foreach (ComplexRecipe.RecipeElement ingredient in recipe.ingredients)
            {
                float available = world.worldInventory.GetAmountWithoutTag(ingredient.material, includeRelatedWorlds: true, fabricator.ForbiddenTags)
                    + fabricator.inStorage.GetAmountAvailable(ingredient.material, fabricator.ForbiddenTags)
                    + fabricator.buildStorage.GetAmountAvailable(ingredient.material, fabricator.ForbiddenTags);
                if (available >= ingredient.amount) return true;
            }
            return false;
        }

        /// <summary>只接受 ObjectLayer 精确名称。</summary>
        private static ObjectLayer ParseLayer(string value)
        {
            if (!Enum.TryParse(value, out ObjectLayer layer) || layer.ToString() != value || (int)layer < 0 || layer >= ObjectLayer.NumLayers)
                throw new ArgumentException("Invalid ObjectLayer: " + value);
            return layer;
        }

        /// <summary>已定位的制造设施。</summary>
        private sealed class FabricatorTarget
        {
            internal int Cell { get; }
            internal ObjectLayer Layer { get; }
            internal GameObject GameObject { get; }
            internal ComplexFabricator Fabricator { get; }

            internal FabricatorTarget(int cell, ObjectLayer layer, GameObject gameObject, ComplexFabricator fabricator)
            {
                Cell = cell;
                Layer = layer;
                GameObject = gameObject;
                Fabricator = fabricator;
            }
        }
    }
}
