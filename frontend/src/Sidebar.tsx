import { NavLink, useLocation } from "react-router-dom";
import {
    Briefcase,
    Database,
    FileText,
    History,
    LayoutDashboard,
    ListChecks,
    Settings,
    Sun
} from "lucide-react";
import {
    Sidebar as SidebarRoot,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarGroupContent,
    SidebarGroupLabel,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem
} from "@/components/ui/sidebar";

const extractionItems = [
    { to: "/reports", label: "Relatórios", icon: FileText },
    { to: "/jobs", label: "Jobs", icon: Briefcase },
    { to: "/tasks", label: "Tarefas", icon: ListChecks },
    { to: "/history", label: "Histórico", icon: History }
];

const systemItems = [{ to: "/settings", label: "Configurações", icon: Settings }];

export function AppSidebar() {
    const { pathname } = useLocation();
    return (
        <SidebarRoot collapsible="icon">
            <SidebarHeader>
                <SidebarMenu>
                    <SidebarMenuItem>
                        <SidebarMenuButton size="lg" asChild>
                            <NavLink to="/">
                                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                                    <Sun className="size-4" />
                                </div>
                                <div className="grid flex-1 text-left text-sm leading-tight">
                                    <span className="truncate font-semibold">Qlik Extractor</span>
                                    <span className="truncate text-xs text-muted-foreground">Grupo Solar</span>
                                </div>
                            </NavLink>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                </SidebarMenu>
            </SidebarHeader>
            <SidebarContent>
                <SidebarGroup>
                    <SidebarGroupContent>
                        <SidebarMenu>
                            <SidebarMenuItem>
                                <SidebarMenuButton asChild tooltip="Início" isActive={pathname === "/"}>
                                    <NavLink to="/" end>
                                        <LayoutDashboard />
                                        <span>Início</span>
                                    </NavLink>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>

                <SidebarGroup>
                    <SidebarGroupLabel>Extração</SidebarGroupLabel>
                    <SidebarGroupContent>
                        <SidebarMenu>
                            {extractionItems.map((item) => (
                                <SidebarMenuItem key={item.to}>
                                    <SidebarMenuButton asChild tooltip={item.label} isActive={pathname.startsWith(item.to)}>
                                        <NavLink to={item.to}>
                                            <item.icon />
                                            <span>{item.label}</span>
                                        </NavLink>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                            ))}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>

                <SidebarGroup>
                    <SidebarGroupLabel>Sistema</SidebarGroupLabel>
                    <SidebarGroupContent>
                        <SidebarMenu>
                            {systemItems.map((item) => (
                                <SidebarMenuItem key={item.to}>
                                    <SidebarMenuButton asChild tooltip={item.label} isActive={pathname.startsWith(item.to)}>
                                        <NavLink to={item.to}>
                                            <item.icon />
                                            <span>{item.label}</span>
                                        </NavLink>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                            ))}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>
            </SidebarContent>
            <SidebarFooter>
                <SidebarMenu>
                    <SidebarMenuItem>
                        <SidebarMenuButton disabled className="opacity-70">
                            <Database />
                            <span className="text-xs">bi2.gruposolar.com.br</span>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                </SidebarMenu>
            </SidebarFooter>
        </SidebarRoot>
    );
}
