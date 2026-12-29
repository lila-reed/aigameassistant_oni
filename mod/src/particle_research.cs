using System;
using System.Reflection;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>读取原生粒子组件和建筑端口；端口位置不代表实际命中。</summary>
    internal static class ParticleResearch
    {
        private static readonly FieldInfo PointsProduced = typeof(NuclearResearchCenterWorkable)
            .GetField("pointsProduced", BindingFlags.Instance | BindingFlags.NonPublic);

        internal static void Describe(GameObject go, JObject fields)
        {
            try { Read(go, fields); }
            catch (Exception)
            {
                // 模组或版本不兼容时不影响其他机器信息，也不把未知当作零。
                fields["particleResearch"] = new JObject { ["available"] = false };
            }
        }

        private static void Read(GameObject go, JObject fields)
        {
            var research = go.GetComponent<NuclearResearchCenter>();
            var manual = go.GetComponent<ManualHighEnergyParticleSpawner>();
            var spawner = go.GetComponent<HighEnergyParticleSpawner>();
            var redirector = go.GetComponent<HighEnergyParticleRedirector>();
            var port = go.GetComponent<HighEnergyParticlePort>();
            if (research == null && manual == null && spawner == null && redirector == null && port == null)
                return;

            var info = new JObject();
            var storage = go.GetComponent<HighEnergyParticleStorage>();
            if (storage != null)
            {
                ParticleResearchValues.AddNumber(info, "particles", storage.Particles);
                ParticleResearchValues.AddNumber(info, "capacity", storage.capacity);
            }
            if (research != null)
            {
                ParticleResearchValues.AddNumber(info, "particlesPerResearchPoint", research.materialPerPoint);
                AddPendingPointFraction(go, info);
            }
            if (manual != null) info["manualDirection"] = manual.Direction.ToString();
            if (spawner != null)
            {
                info["spawnerDirection"] = spawner.Direction.ToString();
                ParticleResearchValues.AddNumber(info, "particleThreshold", spawner.particleThreshold);
            }
            if (redirector != null) info["plateDirection"] = redirector.Direction.ToString();

            var building = go.GetComponent<Building>();
            if (building != null && port != null)
            {
                if (port.particleInputEnabled)
                    AddCell(info, "receiverCell", port.GetHighEnergyParticleInputPortPosition(), go);
                if (port.particleOutputEnabled)
                    AddCell(info, "emissionCell", port.GetHighEnergyParticleOutputPortPosition(), go);
            }
            if (building != null && (port == null || !port.particleOutputEnabled)
                && (manual != null || spawner != null || redirector != null))
            {
                // 发射器的 LauncherUpdate 直接调用 Building.GetHighEnergyParticleOutputCell。
                AddCell(info, "emissionCell", building.GetHighEnergyParticleOutputCell(), go);
            }
            fields["particleResearch"] = info;
        }

        private static void AddPendingPointFraction(GameObject go, JObject info)
        {
            if (PointsProduced == null || PointsProduced.FieldType != typeof(float)) return;
            var workable = go.GetComponent<NuclearResearchCenterWorkable>();
            if (workable == null) return;
            try
            {
                if (PointsProduced.GetValue(workable) is float value)
                    ParticleResearchValues.AddPendingFraction(info, value);
            }
            catch (Exception)
            {
                // 私有字段不可读时保留其余原生读数。
            }
        }

        private static void AddCell(JObject info, string key, int cell, GameObject go)
        {
            if (!Grid.IsValidCell(cell) || !Grid.IsWorldValidCell(cell)) return;
            int origin = Grid.PosToCell(go);
            if (!Grid.IsValidCell(origin) || Grid.WorldIdx[cell] != Grid.WorldIdx[origin]) return;
            var position = ParticleResearchValues.Cell(cell, Grid.WidthInCells);
            if (position != null) info[key] = position;
        }
    }
}
