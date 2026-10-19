type MenuSeed = {
  id: string;
  parentId: string | null;
  name: string;
  type: 'DIR' | 'MENU' | 'BUTTON';
  orderNum: number;
  path?: string;
  perms?: string;
  icon?: string;
};

export const MENUS: MenuSeed[] = [
  { id: 'dir_dashboard', parentId: null, name: '仪表盘', type: 'DIR', orderNum: 1, path: '/dashboard', icon: 'LayoutDashboard' },
  { id: 'menu_dashboard', parentId: 'dir_dashboard', name: '工作台', type: 'MENU', orderNum: 1, path: '', perms: 'dashboard:view' },

  { id: 'dir_collab', parentId: null, name: '项目协同', type: 'DIR', orderNum: 2, path: '/collab', icon: 'FolderKanban' },
  { id: 'menu_workspaces', parentId: 'dir_collab', name: '工作区', type: 'MENU', orderNum: 1, path: '/workspaces', perms: 'workspace:list' },
  { id: 'btn_ws_add', parentId: 'menu_workspaces', name: '工作区新增', type: 'BUTTON', orderNum: 1, perms: 'workspace:add' },
  { id: 'btn_ws_edit', parentId: 'menu_workspaces', name: '工作区编辑', type: 'BUTTON', orderNum: 2, perms: 'workspace:edit' },
  { id: 'btn_ws_remove', parentId: 'menu_workspaces', name: '工作区删除', type: 'BUTTON', orderNum: 3, perms: 'workspace:remove' },
  { id: 'menu_projects', parentId: 'dir_collab', name: '项目', type: 'MENU', orderNum: 2, path: '/projects', perms: 'project:list' },
  { id: 'btn_pj_query', parentId: 'menu_projects', name: '项目详情', type: 'BUTTON', orderNum: 1, perms: 'project:query' },
  { id: 'btn_pj_add', parentId: 'menu_projects', name: '项目新增', type: 'BUTTON', orderNum: 2, perms: 'project:add' },
  { id: 'btn_pj_edit', parentId: 'menu_projects', name: '项目编辑', type: 'BUTTON', orderNum: 3, perms: 'project:edit' },
  { id: 'btn_pj_remove', parentId: 'menu_projects', name: '项目删除', type: 'BUTTON', orderNum: 4, perms: 'project:remove' },
  { id: 'btn_pj_deliver', parentId: 'menu_projects', name: '项目交付', type: 'BUTTON', orderNum: 5, perms: 'project:deliver' },
  { id: 'menu_tasks', parentId: 'dir_collab', name: '任务', type: 'MENU', orderNum: 3, path: '/tasks', perms: 'task:manage' },
  { id: 'menu_files', parentId: 'dir_collab', name: '文件', type: 'MENU', orderNum: 4, path: '/files', perms: 'file:manage' },
  { id: 'btn_file_share', parentId: 'menu_files', name: '文件共享', type: 'BUTTON', orderNum: 1, perms: 'file:share' },

  { id: 'dir_org', parentId: null, name: '组织管理', type: 'DIR', orderNum: 3, path: '/org', icon: 'Users' },
  { id: 'menu_members', parentId: 'dir_org', name: '成员', type: 'MENU', orderNum: 1, path: '/members', perms: 'member:list' },
  { id: 'btn_member_edit', parentId: 'menu_members', name: '成员编辑', type: 'BUTTON', orderNum: 1, perms: 'member:edit' },
  { id: 'btn_member_role', parentId: 'menu_members', name: '分配角色', type: 'BUTTON', orderNum: 2, perms: 'member:assign-role' },
  { id: 'btn_member_suspend', parentId: 'menu_members', name: '停用成员', type: 'BUTTON', orderNum: 3, perms: 'member:suspend' },
  { id: 'btn_member_remove', parentId: 'menu_members', name: '移除成员', type: 'BUTTON', orderNum: 4, perms: 'member:remove' },
  { id: 'menu_invitations', parentId: 'dir_org', name: '邀请', type: 'MENU', orderNum: 2, path: '/invitations', perms: 'invite:list' },
  { id: 'btn_invite_create', parentId: 'menu_invitations', name: '发起邀请', type: 'BUTTON', orderNum: 1, perms: 'invite:send' },
  { id: 'btn_invite_revoke', parentId: 'menu_invitations', name: '撤销邀请', type: 'BUTTON', orderNum: 2, perms: 'invite:revoke' },
  { id: 'menu_depts', parentId: 'dir_org', name: '部门', type: 'MENU', orderNum: 3, path: '/depts', perms: 'dept:manage' },
  { id: 'menu_posts', parentId: 'dir_org', name: '岗位', type: 'MENU', orderNum: 4, path: '/posts', perms: 'post:manage' },
  { id: 'menu_roles', parentId: 'dir_org', name: '角色', type: 'MENU', orderNum: 5, path: '/roles', perms: 'role:list' },
  { id: 'btn_role_add', parentId: 'menu_roles', name: '角色新增', type: 'BUTTON', orderNum: 1, perms: 'role:add' },
  { id: 'btn_role_edit', parentId: 'menu_roles', name: '角色编辑', type: 'BUTTON', orderNum: 2, perms: 'role:edit' },
  { id: 'btn_role_remove', parentId: 'menu_roles', name: '角色删除', type: 'BUTTON', orderNum: 3, perms: 'role:remove' },
  { id: 'btn_role_assign', parentId: 'menu_roles', name: '角色授权', type: 'BUTTON', orderNum: 4, perms: 'role:assign-menu' },

  { id: 'dir_system', parentId: null, name: '系统管理', type: 'DIR', orderNum: 4, path: '/system', icon: 'Settings' },
  { id: 'menu_notices', parentId: 'dir_system', name: '通知公告', type: 'MENU', orderNum: 1, path: '/notices', perms: 'notice:list' },
  { id: 'btn_notice_add', parentId: 'menu_notices', name: '公告发布', type: 'BUTTON', orderNum: 1, perms: 'notice:add' },
  { id: 'btn_notice_edit', parentId: 'menu_notices', name: '公告编辑', type: 'BUTTON', orderNum: 2, perms: 'notice:edit' },
  { id: 'btn_notice_remove', parentId: 'menu_notices', name: '公告删除', type: 'BUTTON', orderNum: 3, perms: 'notice:remove' },
  { id: 'menu_audit', parentId: 'dir_system', name: '审计日志', type: 'MENU', orderNum: 2, path: '/audit', perms: 'audit:list' },
  { id: 'menu_sys_menus', parentId: 'dir_system', name: '菜单管理', type: 'MENU', orderNum: 3, path: '/system/menus', perms: 'menu:list', icon: 'Menu' },
  { id: 'btn_menu_add', parentId: 'menu_sys_menus', name: '菜单新增', type: 'BUTTON', orderNum: 1, perms: 'menu:add' },
  { id: 'btn_menu_edit', parentId: 'menu_sys_menus', name: '菜单编辑', type: 'BUTTON', orderNum: 2, perms: 'menu:edit' },
  { id: 'btn_menu_remove', parentId: 'menu_sys_menus', name: '菜单删除', type: 'BUTTON', orderNum: 3, perms: 'menu:remove' },
  { id: 'menu_sys_dicts', parentId: 'dir_system', name: '字典管理', type: 'MENU', orderNum: 4, path: '/system/dicts', perms: 'dict:list', icon: 'BookOpen' },
  { id: 'btn_dict_add', parentId: 'menu_sys_dicts', name: '字典新增', type: 'BUTTON', orderNum: 1, perms: 'dict:add' },
  { id: 'btn_dict_edit', parentId: 'menu_sys_dicts', name: '字典编辑', type: 'BUTTON', orderNum: 2, perms: 'dict:edit' },
  { id: 'btn_dict_remove', parentId: 'menu_sys_dicts', name: '字典删除', type: 'BUTTON', orderNum: 3, perms: 'dict:remove' },
  { id: 'menu_sys_configs', parentId: 'dir_system', name: '参数设置', type: 'MENU', orderNum: 5, path: '/system/configs', perms: 'config:list', icon: 'SlidersHorizontal' },
  { id: 'btn_config_add', parentId: 'menu_sys_configs', name: '参数新增', type: 'BUTTON', orderNum: 1, perms: 'config:add' },
  { id: 'btn_config_edit', parentId: 'menu_sys_configs', name: '参数编辑', type: 'BUTTON', orderNum: 2, perms: 'config:edit' },
  { id: 'btn_config_remove', parentId: 'menu_sys_configs', name: '参数删除', type: 'BUTTON', orderNum: 3, perms: 'config:remove' },
  { id: 'menu_sys_login_logs', parentId: 'dir_system', name: '登录日志', type: 'MENU', orderNum: 6, path: '/system/login-logs', perms: 'logininfor:list', icon: 'LogIn' },
  { id: 'btn_loginlog_remove', parentId: 'menu_sys_login_logs', name: '日志删除', type: 'BUTTON', orderNum: 1, perms: 'logininfor:remove' },

  { id: 'dir_monitor', parentId: null, name: '系统监控', type: 'DIR', orderNum: 7, path: '/monitor', icon: 'Activity' },
  { id: 'menu_mon_online', parentId: 'dir_monitor', name: '在线用户', type: 'MENU', orderNum: 1, path: '/monitor/online', perms: 'monitor:online:list', icon: 'Wifi' },
  { id: 'btn_mon_online_force', parentId: 'menu_mon_online', name: '强退用户', type: 'BUTTON', orderNum: 1, perms: 'monitor:online:force-logout' },
  { id: 'menu_mon_server', parentId: 'dir_monitor', name: '服务监控', type: 'MENU', orderNum: 2, path: '/monitor/server', perms: 'monitor:server:view', icon: 'Server' },
  { id: 'menu_mon_cache', parentId: 'dir_monitor', name: '缓存监控', type: 'MENU', orderNum: 3, path: '/monitor/cache', perms: 'monitor:cache:view', icon: 'Database' },
  { id: 'menu_mon_job', parentId: 'dir_monitor', name: '定时任务', type: 'MENU', orderNum: 4, path: '/monitor/jobs', perms: 'monitor:job:list', icon: 'Clock' },
  { id: 'btn_mon_job_run', parentId: 'menu_mon_job', name: '执行一次', type: 'BUTTON', orderNum: 1, perms: 'monitor:job:run' },
  { id: 'menu_mon_db', parentId: 'dir_monitor', name: '数据库会话', type: 'MENU', orderNum: 5, path: '/monitor/database', perms: 'monitor:db:view', icon: 'HardDrive' },

  { id: 'dir_billing', parentId: null, name: '计费中心', type: 'DIR', orderNum: 5, path: '/billing', icon: 'CreditCard' },
  { id: 'menu_billing_overview', parentId: 'dir_billing', name: '套餐总览', type: 'MENU', orderNum: 1, path: '/overview', perms: 'billing:view' },
  { id: 'btn_billing_change', parentId: 'menu_billing_overview', name: '变更套餐', type: 'BUTTON', orderNum: 1, perms: 'billing:change' },
  { id: 'menu_billing_events', parentId: 'dir_billing', name: '计费事件', type: 'MENU', orderNum: 2, path: '/events', perms: 'billing:manage' },

  { id: 'dir_im', parentId: null, name: '即时通讯', type: 'DIR', orderNum: 6, path: '/im', icon: 'MessageSquare' },
  { id: 'menu_im', parentId: 'dir_im', name: '消息', type: 'MENU', orderNum: 1, path: '', perms: 'im:view' },
  { id: 'btn_im_use', parentId: 'menu_im', name: '发送消息', type: 'BUTTON', orderNum: 1, perms: 'im:use' },
  { id: 'btn_im_group_create', parentId: 'menu_im', name: '创建群聊', type: 'BUTTON', orderNum: 2, perms: 'im:group:create' },
  { id: 'btn_im_attachment_upload', parentId: 'menu_im', name: '上传附件', type: 'BUTTON', orderNum: 3, perms: 'im:attachment:upload' },
];

// ==================== 模板角色 ====================
const ALL_MENU_IDS = MENUS.map((m) => m.id);

type RoleSeed = {
  key: string;
  name: string;
  sort: number;
  dataScope: 'ALL' | 'CUSTOM' | 'DEPT' | 'DEPT_AND_CHILD' | 'SELF';
  menuIds: string[];
  remark: string;
};

export const ROLES: RoleSeed[] = [
  {
    key: 'OWNER',
    name: '组织拥有者',
    sort: 1,
    dataScope: 'ALL',
    menuIds: ALL_MENU_IDS,
    remark: '不可删除的保留角色，拥有全部权限',
  },
  {
    key: 'ADMIN',
    name: '组织管理员',
    sort: 2,
    dataScope: 'ALL',
    menuIds: ALL_MENU_IDS.filter(
      (id) => id !== 'menu_billing_events' && id !== 'btn_billing_change',
    ),
    remark: '管理组织与项目，不管理资金',
  },
  {
    key: 'MEMBER',
    name: '普通成员',
    sort: 3,
    dataScope: 'DEPT_AND_CHILD',
    menuIds: [
      'dir_dashboard', 'menu_dashboard',
      'dir_collab', 'menu_workspaces', 'menu_projects', 'btn_pj_query', 'btn_pj_add', 'btn_pj_edit',
      'menu_tasks', 'menu_files', 'btn_file_share',
      'dir_org', 'menu_members',
      'dir_system', 'menu_notices',
      'dir_im', 'menu_im', 'btn_im_use', 'btn_im_group_create', 'btn_im_attachment_upload',
    ],
    remark: '参与项目交付',
  },
  {
    key: 'GUEST',
    name: '访客',
    sort: 4,
    dataScope: 'SELF',
    menuIds: [
      'dir_dashboard', 'menu_dashboard',
      'dir_collab', 'menu_workspaces', 'menu_projects', 'btn_pj_query',
      'dir_org', 'menu_members',
      'dir_im', 'menu_im', 'btn_im_use',
    ],
    remark: '只读浏览',
  },
  {
    key: 'FINANCE',
    name: '财务',
    sort: 5,
    dataScope: 'ALL',
    menuIds: [
      'dir_dashboard', 'menu_dashboard',
      'dir_system', 'menu_notices', 'menu_audit',
      'dir_billing', 'menu_billing_overview', 'btn_billing_change', 'menu_billing_events',
    ],
    remark: '管理套餐与计费',
  },
];

