import {expect} from '@playwright/test';

// A family or version with only one option has no extra submenu. Locate the
// exact template key along the public hierarchy, independent of display names.
export async function addRobot(page, template) {
  const panel = page.getByLabel('层级面板');
  await expect(panel.getByRole('button',{name:'添加',exact:true})).toHaveCount(0);
  await panel.locator('[data-hierarchy-target="@scene"]').click({button:'right'});
  await page.getByRole('menuitem',{name:'添加机器人',exact:true}).click();
  const row = id => page.locator('[role="menuitem"][data-entry-id=' + JSON.stringify(id) + ']');
  const leaf = row(template.key);
  for (const id of ['model:' + template.definition_id, 'version:' + (template.version ?? '')]) {
    const branch = row(id);
    await expect(branch.or(leaf)).toBeVisible();
    if (await leaf.count()) break;
    await branch.click();
  }
  await leaf.click();
}
