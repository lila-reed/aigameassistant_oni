using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Lila.OniMcp
{
    /// <summary>可粘贴进纯文本消息的存档绝对矩形。两端均在选区内，左下角为原点。</summary>
    internal sealed class MapRange
    {
        /// <summary>避免一次选择超出地图读取预算。</summary>
        private const int MAX_SIDE = 64;
        private const string Number = @"(0|[1-9][0-9]{0,4})";
        private static readonly Regex Token = new Regex(@"ONI1\[([a-f0-9]{32})/" + Number + "/" + Number +
            "," + Number + ":" + Number + "," + Number + @"\]", RegexOptions.CultureInvariant);
        /// <summary>持久档号，与读档会话无关。</summary>
        internal readonly string Save;
        /// <summary>世界编号、左下格与右上格。</summary>
        internal readonly int World, X, Y, Right, Top;
        /// <summary>规范引用，避免区域被重新解释为其他档或相对坐标。</summary>
        internal string Code => FormattableString.Invariant($"ONI1[{Save}/{World}/{X},{Y}:{Right},{Top}]");
        /// <summary>给玩家展示的两角坐标。</summary>
        internal string Bounds => $"({X}, {Y}) — ({Right}, {Top})";

        /// <summary>框选方负责整理角点。解析外部输入时拒绝逆序、溢出和非规范数值。</summary>
        internal MapRange(string save, int world, int x, int y, int right, int top)
        {
            if (string.IsNullOrEmpty(save) || !Regex.IsMatch(save, @"\A[a-f0-9]{32}\z"))
                throw new ArgumentException("请先保存游戏以取得存档编号。");
            if (world < 0 || world > ushort.MaxValue || x < 0 || y < 0 || right < x || top < y ||
                right > ushort.MaxValue || top > ushort.MaxValue || right-x >= MAX_SIDE || top-y >= MAX_SIDE)
                throw new ArgumentException("请从左下到右上指定区域，宽高均不得超过 64 格。");
            Save=save; World=world; X=x; Y=y; Right=right; Top=top;
        }

        /// <summary>只将完整、合法的纯文本片段变成可操作的引用。</summary>
        internal static IEnumerable<MapRange> Find(string text)
        {
            foreach (Match match in Token.Matches(text))
            {
                int At(int i) => int.Parse(match.Groups[i].Value, CultureInfo.InvariantCulture);
                MapRange area;
                try { area=new MapRange(match.Groups[1].Value,At(2),At(3),At(4),At(5),At(6)); }
                catch (ArgumentException) { continue; }
                yield return area;
            }
        }
    }
}
