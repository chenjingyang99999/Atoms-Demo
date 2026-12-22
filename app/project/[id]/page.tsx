import Workspace from "@/components/Workspace"

export default async function ProjectPage(props: PageProps<"/project/[id]">) {
  const params = await props.params
  const q = (await props.searchParams).q
  return <Workspace projectId={params.id} autoPrompt={typeof q === "string" ? q : undefined} />
}
