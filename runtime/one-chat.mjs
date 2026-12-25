export function createOneChatRouter({enabled,authorize,primaryRoute,lookup,legacy,admitEvidence,maxEvidence=20,maxTotalSnippetChars=8000}) {
  const count=Number.isSafeInteger(maxEvidence)&&maxEvidence>=0?Math.min(maxEvidence,100):20;
  const total=Number.isSafeInteger(maxTotalSnippetChars)&&maxTotalSnippetChars>=0?Math.min(maxTotalSnippetChars,20000):8000;
  return { async route({scope,query}={}) {
    if (!enabled) return await legacy({scope,query});
    let ok=false; try { ok=!!(scope && await authorize(scope)); } catch {}
    if (!ok) return {sessionId:null,evidence:[],indexState:'denied'};
    let sessionId; try { sessionId=await primaryRoute(scope); } catch {}
    if (!sessionId) return {sessionId:null,evidence:[],indexState:'unavailable'};
    let evidence=[],indexState='ready',used=0;
    try {
      if(typeof lookup!=='function'||typeof admitEvidence!=='function') throw new Error('evidence gate unavailable');
      const rows=await lookup({scope,query});
      if (!Array.isArray(rows)) throw new Error('index unavailable');
      for(const item of rows) {
        if(evidence.length>=count) break;
        let admitted=false; try { admitted=(await admitEvidence({item,scope}))===true; } catch {}
        if(!admitted||!item||typeof item!=='object') continue;
        const id=typeof item.id==='string'?item.id.slice(0,200):'';
        const locator=typeof item.locator==='string'?item.locator.slice(0,500):'';
        const snippet=typeof item.snippet==='string'?item.snippet.slice(0,Math.min(2000,total-used)):'';
        if(used+snippet.length>total) break;
        used+=snippet.length;evidence.push({id,locator,snippet});
      }
    } catch { evidence=[];indexState='unavailable'; }
    return {sessionId,evidence,indexState};
  }};
}
