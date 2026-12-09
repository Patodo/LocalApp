import React from 'react';
import {render,screen,fireEvent,waitFor,cleanup,within} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {AuthProvider} from '../components/auth-modals/auth-provider';
import Market from '../app/(dashboard)/market/page';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('browses applications and searches through the permission-filtered API',async()=>{
 const fetcher=vi.fn(async(url:string)=>new Response(JSON.stringify({success:true,data:{apps:url.includes('q=missing')?[]:[{userId:'alice',name:'demo',authorName:'示例作者',description:'文档工具',currentVersion:1,updatedAt:'2026-10-11'}],total:url.includes('q=missing')?0:1}})));
 vi.stubGlobal('fetch',fetcher);render(<AuthProvider><Market/></AuthProvider>);
 const card = await screen.findByRole('button',{name:'demo 操作'});
 fireEvent.click(card);
 const menu = await screen.findByRole('menu',{name:'demo 操作'});
 expect(within(menu).getByText('demo',{exact:true})).toBeInTheDocument();
 expect(within(menu).getByText('作者 示例作者')).toBeInTheDocument();
 expect(within(menu).getByRole('menuitem',{name:'打开应用'})).toHaveAttribute('href','/alice/demo');
 expect(within(menu).getByRole('menuitem',{name:'添加到画布'})).toBeInTheDocument();
 fireEvent.click(within(menu).getByRole('menuitem',{name:'详情'}));
 const drawer = await screen.findByRole('dialog',{name:'demo'});
 expect(within(drawer).getByText(/作者 示例作者/)).toBeInTheDocument();
 fireEvent.click(within(drawer).getByRole('button',{name:'关闭应用详情'}));
 fireEvent.change(screen.getByRole('textbox',{name:'搜索应用'}),{target:{value:'missing'}});
 await screen.findByText('没有找到匹配的应用');
 expect(fetcher).toHaveBeenLastCalledWith('/api/market/apps?q=missing&page=1&limit=24',expect.anything());
 fireEvent.click(screen.getByRole('button',{name:'清空搜索'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'demo 操作'})).toBeInTheDocument());
});

it('switches between categories in the market', async () => {
 const application = {userId:'alice',name:'wiki',description:'文档工具',currentVersion:1};
 const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify({success:true,data:
   url.includes('folder=knowledge') ? {apps:[application],total:1} : {
     apps:[application],total:1,folders:[{id:'knowledge',name:'知识文档',total:1,preview:[application]}],
   }
 })));
 vi.stubGlobal('fetch',fetcher);
 render(<AuthProvider><Market/></AuthProvider>);
 const category = await screen.findByRole('tab',{name:'知识文档'});
 fireEvent.mouseDown(category,{button:0,ctrlKey:false});
 expect(category).toHaveAttribute('aria-selected','true');
 const panel = await screen.findByRole('tabpanel',{name:'知识文档'});
 await within(panel).findByRole('button',{name:'wiki 操作'});
 expect(fetcher).toHaveBeenCalledWith('/api/market/apps?q=&page=1&limit=24&folder=knowledge',expect.anything());
});
