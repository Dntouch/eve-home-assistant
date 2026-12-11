const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const js = fs.readFileSync(process.env.EVE_PANEL_JS || path.join(__dirname,"../frontend/chat-panel.js"));

test("mobile panel uses the HA API, shows queued messages, and allows own direct input", async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]});
  const requests = [];
  let release, joined;
  const server = http.createServer((req,res)=>{
    const json = x=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(x));
    if(req.url==="/panel.js") return res.writeHead(200,{"Content-Type":"application/javascript"}).end(js);
    if(req.url==="/api") {
      let raw="";req.on("data",c=>raw+=c);
      req.on("end",()=>{
        const msg=JSON.parse(raw);
        requests.push(msg);
        if (msg.action==="list") return json({conversations:[{id:"samChat",title:"Meine Recherche"}],busy:true});
        if (msg.action==="read") return json({messages:[],turn:null,busy:true});
        if (msg.action==="send" && msg.turn_id) {
          joined=msg;
          return json({joined:true,turn_id:"self",conversation_id:"samChat",status:"running",version:2});
        }
        if (msg.action==="send") return json({joined:false,turn_id:"self",conversation_id:"samChat",
                                             status:"queued",cancellable:true,version:1,input:msg.text});
        if (msg.action==="status" && msg.version===1) {
          release=()=>json({turn_id:"self",conversation_id:"samChat",status:"running",cancellable:true,version:2});
          return;
        }
        if (msg.action==="status") { setTimeout(()=>{if(!res.destroyed)json({turn_id:"self",status:"running",version:2,cancellable:true});},200); return; }
        json({});
      });
      return;
    }
    res.writeHead(200,{"Content-Type":"text/html"}).end(`<script type=module>
      import "/panel.js";
      const pane = document.createElement("eve-agent-chat-panel");
      document.body.append(pane);
      pane.hass={user:{id:"HA_ACCOUNT"},callApi: async (method,path,data)=>{
        if(path!=="eve_agent/chat") throw Error(path);
        const r=await fetch("/api",{method,body:JSON.stringify(data)});return r.json();
      }};
      pane.panel={config:{entry_id:"activeIntegration"}};
    </script>`);
  });
  try {
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto("http://127.0.0.1:"+server.address().port);
    await page.getByText("EVE arbeitet bereits.",{exact:true}).waitFor();
    await page.locator("#draft").fill("Frage");
    await page.getByRole("button",{name:"Senden",exact:true}).click();
    await page.getByText("EVE arbeitet bereits · Deine Nachricht ist vorgemerkt.").waitFor();
    await page.locator("article.user").filter({hasText:"Frage"}).waitFor();
    await page.getByText("Du · Vorgemerkt",{exact:true}).waitFor();
    assert.equal(await page.locator("#direct").isVisible(),false);
    for(let i=0;!release&&i<100;i++)await new Promise(r=>setTimeout(r,10));
    assert.ok(release);release();
    await page.getByText("EVE bearbeitet jetzt diesen Turn …").waitFor();
    await page.locator("#draft").fill("Nachtrag");
    await page.getByRole("button",{name:"Jetzt senden"}).click();
    await page.locator("article.user").filter({hasText:"Nachtrag"}).waitFor();
    assert.equal(joined.turn_id,"self");
    assert.equal(joined.conversation_id,"samChat");
    assert.ok(requests.every(x=>x.entry_id==="activeIntegration"&&!x.user_id&&!x.token));
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
});
