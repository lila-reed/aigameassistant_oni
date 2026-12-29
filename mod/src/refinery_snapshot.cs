using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static class RefinerySnapshot
    {
        internal static double? Estimate(LiquidCooledRefinery machine, ComplexRecipe recipe)
        {
            if (recipe?.results == null || recipe.results.Length == 0) return null;
            var first = recipe.results[0];
            var product = ElementLoader.FindElementByTag(first.material);
            if (product == null || product.id == SimHashes.Vacuum || product.id == SimHashes.Void) return null;
            return RefineryHeat.Energy(first.amount, product.specificHeatCapacity, product.highTemp,
                machine.outputTemperature, machine.thermalFudge);
        }

        internal static JObject Read(LiquidCooledRefinery machine)
        {
            var working = machine.CurrentWorkingOrder;
            double? energy = Estimate(machine, working);
            var coolant = new JArray();
            double mass = 0, capacity = 0;
            bool complete = true;
            void Inspect(string stage, Storage storage)
            {
                if (storage == null) { complete = false; return; }
                foreach (var item in storage.items)
                {
                    if (item == null || !item.HasTag(machine.coolantTag)) continue;
                    var p = item.GetComponent<PrimaryElement>();
                    if (p == null || p.Element == null) { complete = false; continue; }
                    if (p.Mass <= 0) continue;
                    double specific = p.Element.specificHeatCapacity;
                    var sample = new JObject
                    {
                        ["stage"] = stage, ["element"] = p.Element.id.ToString(), ["massKg"] = p.Mass,
                        ["temperatureK"] = p.Temperature, ["specificHeat"] = specific, ["highTempK"] = p.Element.highTemp
                    };
                    coolant.Add(sample);
                    if (stage != "working") continue;
                    mass += p.Mass;
                    capacity += p.Mass * specific;
                }
            }
            Inspect("input", machine.inStorage);
            Inspect("working", machine.buildStorage);
            Inspect("output", machine.outStorage);
            // 升温分摊以加工仓内冷却剂总热容为分母。进料仓和排液仓不参与这一炉。
            double? rise = complete && energy.HasValue && mass >= machine.minCoolantMass ?
                RefineryHeat.Rise(energy.Value, capacity) : null;
            return new JObject
            {
                ["minimumCoolantKg"] = machine.minCoolantMass,
                ["currentRecipeId"] = working?.id,
                ["currentHeatKDTU"] = energy.HasValue ? new JValue(energy.Value) : JValue.CreateNull(),
                ["workingRiseK"] = rise.HasValue ? new JValue(rise.Value) : JValue.CreateNull(),
                ["coolant"] = coolant, ["partial"] = !complete
            };
        }
    }
}
