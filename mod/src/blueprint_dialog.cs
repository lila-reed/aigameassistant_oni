using System;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.UI;
using InputField = UnityEngine.UI.InputField;
using Label = UnityEngine.UI.Text;
using Image = UnityEngine.UI.Image;

namespace Lila.OniMcp
{
    /// <summary>玩家私库和建造面板，没有可由 Agent 调用的本地文件或批量建造接口。</summary>
    public sealed partial class ChatWindow
    {
        private const int LIBRARY_PAGE_SIZE=6;
        /// <summary>独占地图点击，避免对话框后面的工具收到事件。</summary>
        private RectTransform blueprintDialog;
        private string pendingJson;
        private bool buildReady,instantBuild;

        /// <summary>底层编辑器保留草稿，退出对话框时不改变内容。</summary>
        private void CloseDialog()
        {
            if(blueprintDialog==null) return;
            blueprintDialog.gameObject.SetActive(false);
            Destroy(blueprintDialog.gameObject);
            blueprintDialog=null;
        }

        /// <summary>居中显示导入或本机文件列表。</summary>
        private RectTransform Dialog(string title)
        {
            CloseDialog();
            blueprintDialog=Box(background,"Blueprint.Dialog",0,0,0,0,new Color(0.03f,0.03f,0.09f,0.66f));
            blueprintDialog.anchorMin=Vector2.zero;
            blueprintDialog.anchorMax=Vector2.one;
            blueprintDialog.offsetMin=blueprintDialog.offsetMax=Vector2.zero;
            const int width=570,height=492;
            var panel=Box(blueprintDialog,"Sheet",0,0,width,height,PANEL);
            panel.anchorMin=panel.anchorMax=panel.pivot=Vector2.one*0.5f;
            panel.localScale=Vector3.one*Mathf.Min(1f,background.rect.width/(width+20),background.rect.height/(height+20));
            Box(panel,"Header",0,0,width,54,DARK);
            Box(panel,"Accent",0,0,5,54,ACCENT);
            TextAt(panel,title,21,19,0,415,54,Color.white);
            MakeButton(panel,"取消",475,10,76,34,TOOLBAR,CloseDialog);
            return panel;
        }

        /// <summary>先校验整份文本，再等待玩家指定左下角。文件名和目录不进入分享数据。</summary>
        private void StageImport(string json,Label error,bool local)
        {
            try
            {
                json=json.Trim().TrimStart('\uFEFF');
                var parsed=BlueprintSheet.Parse(json,0,0);
                CloseDialog();
                Mode("import");
                pendingJson=json;
                if(local) editor.LocalDraft=true;
                hint.text="已读取 "+parsed.Items.Count+" 条记录，点击地图指定左下角。\n定位会替换草稿，确认前不会施工。";
            }
            catch(Exception e) { error.text="导入失败 · "+e.Message; }
        }

        /// <summary>文本输入框为纯文本，粘贴和手动输入共享解析器。</summary>
        private void ShowImport()
        {
            var panel=Dialog("导入蓝图文本");
            TextAt(panel,"输入完整的 oni.blueprint.v1 JSON，或用 Ctrl+V 粘贴。",16,20,61,530,32,MUTED);
            var box=Box(panel,"JSON",20,101,530,267,DARK);
            var content=TextAt(box,"",15,10,8,510,251,Color.white,TextAnchor.UpperLeft);
            var input=box.gameObject.AddComponent<InputField>();
            input.targetGraphic=box.GetComponent<Image>();
            input.textComponent=content;
            input.lineType=InputField.LineType.MultiLineNewline;
            input.placeholder=TextAt(box,"在此输入蓝图字符串…",16,10,8,510,251,MUTED,TextAnchor.UpperLeft);
            var report=TextAt(panel,"解析失败时保留当前草稿。",15,20,373,530,53,MUTED);
            input.onValueChanged.AddListener(s=>report.text="已输入 "+s.Length+" 字符");
            MakeButton(panel,"从剪贴板导入",20,435,174,38,TOOLBAR,
                ()=>StageImport(GUIUtility.systemCopyBuffer,report,false));
            MakeButton(panel,"校验并定位",376,435,174,38,ACCENT,
                ()=>StageImport(input.text,report,false));
            input.ActivateInputField();
        }

        /// <summary>只操作玩家本机目录。每页只显示摘要，选取后按原始文件重新校验。</summary>
        private void ShowLibrary(int page)
        {
            var store=new BlueprintStore();
            var entries=store.List();
            int last=Math.Max(0,(entries.Count-1)/LIBRARY_PAGE_SIZE);
            page=Math.Max(0,Math.Min(page,last));
            var panel=Dialog("本地蓝图库  ·  "+entries.Count+" 份");
            var report=TextAt(panel,"跨存档可用，仅存本机。选择蓝图后在地图上定位。",15,20,56,530,44,MUTED);
            if(entries.Count==0) TextAt(panel,"暂无蓝图。回到编辑器点「存入本地」。",18,20,175,530,74,Color.white,TextAnchor.MiddleCenter);
            int y=104;
            foreach(var entry in entries.Skip(page*LIBRARY_PAGE_SIZE).Take(LIBRARY_PAGE_SIZE))
            {
                string name=string.IsNullOrWhiteSpace(entry.Title)?"未命名":entry.Title.Replace("\n"," ").Replace("\r"," ");
                if(name.Length>19) name=name.Substring(0,18)+"…";
                var row=MakeButton(panel,"",20,y,530,48,DARK,()=>{
                    try { StageImport(store.Load(entry.FileName),report,true); }
                    catch(Exception e) { report.text="读取失败 · "+e.Message; }
                });
                row.interactable=entry.Valid;
                TextAt(row.transform,entry.Valid?name:"格式无效",16,12,0,326,48,Color.white);
                TextAt(row.transform,entry.Valid?entry.Width+" × "+entry.Height+" 格 · "+entry.Count+" 条":"请检查文件",
                    14,340,1,178,22,GREEN,TextAnchor.MiddleRight);
                TextAt(row.transform,entry.FileName,12,313,23,205,22,MUTED,TextAnchor.MiddleRight);
                y+=54;
            }
            MakeButton(panel,"上一页",20,435,110,38,TOOLBAR,()=>SafeEdit(()=>ShowLibrary(page-1))).interactable=page>0;
            TextAt(panel,(page+1)+" / "+(last+1),16,150,435,270,38,Color.white,TextAnchor.MiddleCenter);
            MakeButton(panel,"下一页",440,435,110,38,TOOLBAR,()=>SafeEdit(()=>ShowLibrary(page+1))).interactable=page<last;
        }

        /// <summary>只在玩家已开沙盒的存档中允许显式切换瞬建。默认普通施工。</summary>
        private void ToggleBuildMode()
        {
            if(!SandboxCommands.Enabled) return;
            instantBuild=!instantBuild;
            if(canvasMap.Mode=="locate" && located) PreviewBuild();
            else
            {
                RefreshButtons();
                hint.text=instantBuild?"选中沙盒瞬建，仍需解锁科技。":"普通施工由复制人执行。";
            }
        }

        /// <summary>玩家可选的常规规划设置，不影响解锁或施工运料。</summary>
        private void ToggleShortagePlanning()
        {
            ShortagePlanning.SetEnabled(!ShortagePlanning.Enabled);
            RefreshButtons();
            if(canvasMap.Mode=="locate" && located) PreviewBuild();
            else hint.text=ShortagePlanning.Enabled
                ? "缺料规划已开启。仍需科技解锁、合法位置和实际运料。"
                : "缺料规划已关闭。";
        }

        /// <summary>定位与已预检分开记录，便于切换模式后重新检查。</summary>
        private bool located;

        /// <summary>定位后只显示结果，失败允许修改位置或继续编辑。</summary>
        private void PreviewBuild()
        {
            Mode("locate");
            located=true;
            string result=BlueprintBuild.Run(editor.Sheet,instantBuild,false);
            buildReady=true;
            RefreshButtons();
            hint.text=result+"\n点击地图可改位置。";
        }

        /// <summary>再次执行整批预检，不复用过期的游戏判定。</summary>
        private void ConfirmBuild()
        {
            if(!buildReady || canvasMap.Mode!="locate") return;
            Mode("add");
            hint.text=BlueprintBuild.Run(editor.Sheet,instantBuild,true);
        }
    }
}
