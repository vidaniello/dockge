<template>
    <transition name="slide-fade" appear>
        <div>
            <h1 v-if="isAdd" class="mb-3">{{ $t("compose") }}</h1>
            <h1 v-else class="mb-3">
                <Uptime :stack="globalStack" :pill="true" /> {{ stack.name }}
                <span v-if="$root.agentCount > 1 && endpoint !== ''" class="agent-name">
                    ({{ endpointDisplay }})
                </span>
            </h1>

            <div v-if="stack.isManagedByDockge" class="mb-3">
                <div class="btn-group me-2" role="group">
                    <button v-if="isEditMode" class="btn btn-primary" :disabled="processing" @click="deployStack">
                        <font-awesome-icon icon="rocket" class="me-1" />
                        {{ $t("deployStack") }}
                    </button>

                    <button v-if="isEditMode" class="btn btn-normal" :disabled="processing" @click="saveStack">
                        <font-awesome-icon icon="save" class="me-1" />
                        {{ $t("saveStackDraft") }}
                    </button>

                    <button v-if="!isEditMode" class="btn btn-secondary" :disabled="processing" @click="enableEditMode">
                        <font-awesome-icon icon="pen" class="me-1" />
                        {{ $t("editStack") }}
                    </button>

                    <button v-if="!isEditMode && !active" class="btn btn-primary" :disabled="processing" @click="startStack">
                        <font-awesome-icon icon="play" class="me-1" />
                        {{ $t("startStack") }}
                    </button>

                    <button v-if="!isEditMode && active" class="btn btn-normal " :disabled="processing" @click="restartStack">
                        <font-awesome-icon icon="rotate" class="me-1" />
                        {{ $t("restartStack") }}
                    </button>

                    <button v-if="!isEditMode" class="btn btn-normal" :disabled="processing" @click="updateStack">
                        <font-awesome-icon icon="cloud-arrow-down" class="me-1" />
                        {{ $t("updateStack") }}
                        <span v-if="imageUpdates && imageUpdates.updates > 0" class="badge bg-warning text-dark ms-1">{{ imageUpdates.updates }}</span>
                    </button>

                    <button v-if="!isEditMode && active" class="btn btn-normal" :disabled="processing" @click="stopStack">
                        <font-awesome-icon icon="stop" class="me-1" />
                        {{ $t("stopStack") }}
                    </button>

                    <BDropdown right text="" variant="normal">
                        <BDropdownItem @click="downStack">
                            <font-awesome-icon icon="stop" class="me-1" />
                            {{ $t("downStack") }}
                        </BDropdownItem>
                        <BDropdownItem v-if="!isEditMode" @click="checkImageUpdates">
                            <font-awesome-icon icon="arrows-rotate" class="me-1" />
                            {{ $t("checkImageUpdates") }}
                        </BDropdownItem>
                        <BDropdownItem v-if="!isEditMode" @click="openFolderDialog">
                            <font-awesome-icon icon="folder" class="me-1" />
                            {{ $t("moveToFolder") }}
                        </BDropdownItem>
                        <BDropdownItem v-if="!isEditMode && consoleEnabled" @click="$router.push(`/console/stack/${stack.name}` + (endpoint ? `/${endpoint}` : ''))">
                            <font-awesome-icon icon="terminal" class="me-1" />
                            {{ $t("stackConsole") }}
                        </BDropdownItem>
                        <BDropdownItem v-if="!isEditMode" @click="openRenameDialog">
                            <font-awesome-icon icon="pen" class="me-1" />
                            {{ $t("renameStack") }}
                        </BDropdownItem>
                    </BDropdown>
                </div>

                <button v-if="isEditMode && !isAdd" class="btn btn-normal" :disabled="processing" @click="discardStack">{{ $t("discardStack") }}</button>
                <button v-if="!isEditMode" class="btn btn-danger" :disabled="processing" @click="openDeleteDialog">
                    <font-awesome-icon icon="trash" class="me-1" />
                    {{ $t("deleteStack") }}
                </button>
            </div>

            <!-- The compose file has lost x-dockge.folder -->
            <div v-if="globalStack && globalStack.folderMismatch && !isEditMode && !isAdd" class="alert alert-warning mb-3">
                <div class="mb-2">{{ $t("folderMismatch", [ globalStack.folder ]) }}</div>
                <button class="btn btn-sm btn-primary me-2" :disabled="processing" @click="alignFolder(stack.name, 'compose')">{{ $t("folderWriteAgain") }}</button>
                <button class="btn btn-sm btn-normal me-2" :disabled="processing" @click="alignFolder(stack.name, 'remove')">{{ $t("folderLeave") }}</button>
                <button v-if="folderMismatchCount > 1" class="btn btn-sm btn-normal" :disabled="processing" @click="alignFolder(null, 'compose')">{{ $t("folderWriteAgainAll", [ folderMismatchCount ]) }}</button>
            </div>

            <!-- URLs -->
            <div v-if="urls.length > 0" class="mb-3">
                <a v-for="(urlItem, index) in urls" :key="index" target="_blank" :href="urlItem.url">
                    <span class="badge bg-secondary me-2">{{ urlItem.display }}</span>
                </a>
            </div>

            <!-- Storage (ZFS) -->
            <div v-if="storageStatus && storageStatus.zfs && stack.isManagedByDockge && !isAdd" class="mb-3 storage-line">
                <font-awesome-icon icon="hard-drive" class="me-1 storage-icon" />
                <template v-if="stackStorage && stackStorage.isDataset">
                    <span class="badge bg-success me-2">{{ $t("storageStackIsDataset") }}</span>
                    <code>{{ stackStorage.dataset }}</code>
                </template>
                <template v-else-if="stackStorage && !isAdd">
                    <span class="badge bg-secondary me-2">{{ $t("storageStackIsFolder") }}</span>
                    <span class="storage-muted">{{ $t("storageInsideDataset", [ stackStorage.dataset ]) }}</span>
                </template>
                <router-link v-if="storageStatus.problems.length > 0" to="/settings/storage" class="badge bg-warning text-dark ms-2 text-decoration-none">
                    <font-awesome-icon icon="exclamation-circle" class="me-1" />
                    {{ $tc("storageProblemsLink", storageStatus.problems.length) }}
                </router-link>
            </div>

            <!-- Progress Terminal -->
            <transition name="slide-fade" appear>
                <Terminal
                    v-show="showProgressTerminal"
                    ref="progressTerminal"
                    class="mb-3 terminal"
                    :name="terminalName"
                    :endpoint="endpoint"
                    :rows="progressTerminalRows"
                    @has-data="showProgressTerminal = true; submitted = true;"
                ></Terminal>
            </transition>

            <div v-if="stack.isManagedByDockge" class="row">
                <div class="col-lg-6">
                    <!-- General -->
                    <div v-if="isAdd">
                        <h4 class="mb-3">{{ $t("general") }}</h4>
                        <div class="shadow-box big-padding mb-3">
                            <!-- Stack Name -->
                            <div>
                                <label for="name" class="form-label">{{ $t("stackName") }}</label>
                                <input id="name" v-model="stack.name" type="text" class="form-control" required @blur="stackNameToLowercase">
                                <div class="form-text">{{ $t("Lowercase only") }}</div>
                            </div>

                            <!-- Endpoint -->
                            <div class="mt-3">
                                <label for="name" class="form-label">{{ $t("dockgeAgent") }}</label>
                                <select v-model="stack.endpoint" class="form-select">
                                    <option v-for="(agent, agentEndpoint) in $root.agentList" :key="agentEndpoint" :value="agentEndpoint" :disabled="$root.agentStatusList[agentEndpoint] != 'online'">
                                        ({{ $root.agentStatusList[agentEndpoint] }}) {{ (agent.name !== '') ? agent.name : agent.url || $t("Current") }}
                                    </option>
                                </select>
                            </div>

                            <!-- ZFS: the folder of the new stack as a dataset -->
                            <div v-if="storageStatus && storageStatus.canCreate" class="form-check mt-3">
                                <input id="create-as-dataset" v-model="createAsDataset" class="form-check-input" type="checkbox">
                                <label class="form-check-label" for="create-as-dataset">{{ $t("createAsDataset") }}</label>
                                <div class="form-text">{{ $t("createAsDatasetHint", [ `${storageStatus.dataset}/${stack.name || "…"}` ]) }}</div>
                            </div>
                        </div>
                    </div>

                    <!-- Containers -->
                    <h4 class="mb-3">{{ $tc("container", 2) }}</h4>

                    <div v-if="isEditMode" class="input-group mb-3">
                        <input
                            v-model="newContainerName"
                            :placeholder="$t(`New Container Name...`)"
                            class="form-control"
                            @keyup.enter="addContainer"
                        />
                        <button class="btn btn-primary" @click="addContainer">
                            {{ $t("addContainer") }}
                        </button>
                    </div>

                    <div ref="containerList">
                        <Container
                            v-for="(service, name) in jsonConfig.services"
                            :key="name"
                            :name="name"
                            :is-edit-mode="isEditMode"
                            :first="name === Object.keys(jsonConfig.services)[0]"
                            :serviceStatus="serviceStatusList[name]"
                            :dockerStats="dockerStats"
                            :updateInfo="imageUpdates?.services?.[name] ?? null"
                            :interpolationProblems="interpolationProblems.filter((problem) => problem.path[0] === 'services' && problem.path[1] === name)"
                            @start-service="startService"
                            @stop-service="stopService"
                            @restart-service="restartService"
                        />
                    </div>

                    <!-- Files of the stack and of its volumes -->
                    <StackFiles
                        v-if="!isEditMode && !isAdd"
                        :endpoint="endpoint"
                        :stack-name="stack.name"
                        :services="serviceNames"
                        :volume-roots="fileVolumeRoots"
                    />

                    <!-- Storage on ZFS: volumes, conversions, adoptions -->
                    <StackStorage
                        v-if="!isEditMode && !isAdd && stackStorage && storageStatus && storageStatus.zfs && storageStatus.canCreate"
                        :endpoint="endpoint"
                        :stack-name="stack.name"
                        :storage="stackStorage"
                        :status="storageStatus"
                        @changed="onStorageChanged"
                    />

                    <!-- Named volumes, anonymous volumes, tmpfs -->
                    <StackVolumes
                        v-if="!isEditMode && !isAdd && stackVolumes.length > 0"
                        :volumes="stackVolumes"
                        :is-dataset="!!stackStorage?.isDataset"
                    />

                    <!-- Snapshots of a stack that is a ZFS dataset -->
                    <StackSnapshots
                        v-if="!isEditMode && !isAdd && stackStorage && stackStorage.isDataset && storageStatus && storageStatus.canCreate"
                        ref="snapshots"
                        :endpoint="endpoint"
                        :stack-name="stack.name"
                        @rolled-back="loadStack"
                    />

                    <button v-if="false && isEditMode && jsonConfig.services && Object.keys(jsonConfig.services).length > 0" class="btn btn-normal mb-3" @click="addContainer">{{ $t("addContainer") }}</button>

                    <!-- General -->
                    <div v-if="isEditMode">
                        <h4 class="mb-3">{{ $t("extra") }}</h4>
                        <div class="shadow-box big-padding mb-3">
                            <!-- URLs -->
                            <div class="mb-4">
                                <label class="form-label">
                                    {{ $tc("url", 2) }}
                                </label>
                                <ArrayInput name="urls" :display-name="$t('url')" placeholder="https://" object-type="x-dockge" />
                            </div>
                        </div>
                    </div>

                    <!-- Logs: all services (combined) or a single service -->
                    <div v-show="!isEditMode">
                        <ExpandableBox :title="$t('terminal')" resizable storage-key="stackLogs" :height="315" :min-height="150" class="mb-3">
                            <template #actions>
                                <div v-if="serviceNames.length > 1" class="log-tabs" role="group">
                                    <button
                                        type="button"
                                        class="btn btn-sm"
                                        :class="logService === '' ? 'btn-primary' : 'btn-normal'"
                                        @click="selectLogService('')"
                                    >
                                        {{ $t("allServices") }}
                                    </button>
                                    <button
                                        v-for="serviceName in serviceNames"
                                        :key="serviceName"
                                        type="button"
                                        class="btn btn-sm"
                                        :class="logService === serviceName ? 'btn-primary' : 'btn-normal'"
                                        @click="selectLogService(serviceName)"
                                    >
                                        {{ serviceName }}
                                    </button>
                                </div>
                            </template>
                            <Terminal
                                :key="logTerminalName"
                                class="terminal"
                                :name="logTerminalName"
                                :endpoint="endpoint"
                                :rows="combinedTerminalRows"
                                :cols="combinedTerminalCols"
                            ></Terminal>
                        </ExpandableBox>
                    </div>
                </div>
                <div class="col-lg-6">
                    <!-- YAML editor -->
                    <ExpandableBox :title="stack.composeFileName" class="mb-3">
                        <template #actions="{ expanded }">
                            <button v-if="isEditMode" class="btn btn-sm btn-normal" :title="$t('insertHostPathHint')" @click="insertHostPath">
                                <font-awesome-icon icon="folder-open" class="me-1" />
                                {{ $t("insertHostPath") }}
                            </button>
                            <template v-if="expanded && isEditMode">
                                <button class="btn btn-sm btn-primary" :disabled="processing" @click="deployStack">
                                    <font-awesome-icon icon="rocket" class="me-1" />
                                    {{ $t("deployStack") }}
                                </button>
                                <button class="btn btn-sm btn-normal" :disabled="processing" @click="saveStack">
                                    <font-awesome-icon icon="save" class="me-1" />
                                    {{ $t("saveStackDraft") }}
                                </button>
                            </template>
                        </template>
                        <template #default="{ expanded }">
                            <div class="shadow-box editor-box" :class="{'edit-mode' : isEditMode, 'fill': expanded}">
                                <code-mirror
                                    ref="editor"
                                    v-model="stack.composeYAML"
                                    :extensions="extensions"
                                    minimal
                                    wrap="true"
                                    :dark="$root.isDark"
                                    tab="true"
                                    :disabled="!isEditMode"
                                    :hasFocus="editorFocus"
                                    @change="yamlCodeChange"
                                />
                            </div>
                        </template>
                        <template #footer>
                            <div v-if="isEditMode && yamlError" class="mt-2 yaml-error">
                                {{ yamlError }}
                            </div>
                            <InterpolationProblems :problems="otherInterpolationProblems" />
                        </template>
                    </ExpandableBox>

                    <!-- ENV editor (read-only when not in edit mode) -->
                    <ExpandableBox v-if="isEditMode || stack.composeENV" title=".env" class="mb-3">
                        <template #actions="{ expanded }">
                            <button v-if="!isEditMode" class="btn btn-sm btn-normal" :title="envRevealed ? $t('hideValues') : $t('showValues')" @click="envRevealed = !envRevealed">
                                <font-awesome-icon :icon="envRevealed ? 'eye-slash' : 'eye'" />
                            </button>
                            <template v-if="expanded && isEditMode">
                                <button class="btn btn-sm btn-primary" :disabled="processing" @click="deployStack">
                                    <font-awesome-icon icon="rocket" class="me-1" />
                                    {{ $t("deployStack") }}
                                </button>
                                <button class="btn btn-sm btn-normal" :disabled="processing" @click="saveStack">
                                    <font-awesome-icon icon="save" class="me-1" />
                                    {{ $t("saveStackDraft") }}
                                </button>
                            </template>
                        </template>
                        <template #default="{ expanded }">
                            <div class="shadow-box editor-box env-box" :class="{'edit-mode' : isEditMode, 'fill': expanded, 'concealed': envConcealed}">
                                <!-- .env usually contains passwords: blurred until the user asks to see it -->
                                <button v-if="envConcealed" type="button" class="btn btn-normal reveal-button" @click="envRevealed = true">
                                    <font-awesome-icon icon="eye" class="me-1" />
                                    {{ $t("showValues") }}
                                </button>
                                <code-mirror
                                    ref="editorEnv"
                                    v-model="stack.composeENV"
                                    :extensions="extensionsEnv"
                                    minimal
                                    wrap="true"
                                    :dark="$root.isDark"
                                    tab="true"
                                    :disabled="!isEditMode"
                                    :hasFocus="editorFocus"
                                    @change="yamlCodeChange"
                                />
                            </div>
                        </template>
                    </ExpandableBox>

                    <div v-if="isEditMode">
                        <!-- Volumes -->
                        <div v-if="false">
                            <h4 class="mb-3">{{ $tc("volume", 2) }}</h4>
                            <div class="shadow-box big-padding mb-3">
                            </div>
                        </div>

                        <!-- Networks -->
                        <h4 class="mb-3">{{ $tc("network", 2) }}</h4>
                        <div class="shadow-box big-padding mb-3">
                            <NetworkInput />
                        </div>
                    </div>

                    <!-- <div class="shadow-box big-padding mb-3">
                        <div class="mb-3">
                            <label for="name" class="form-label"> Search Templates</label>
                            <input id="name" v-model="name" type="text" class="form-control" placeholder="Search..." required>
                        </div>

                        <prism-editor v-if="false" v-model="yamlConfig" class="yaml-editor" :highlight="highlighter" line-numbers @input="yamlCodeChange"></prism-editor>
                    </div>-->
                </div>
            </div>

            <div v-if="!stack.isManagedByDockge && !processing">
                {{ $t("stackNotManagedByDockgeMsg") }}
            </div>

            <PathPicker ref="pathPicker" :endpoint="endpoint" :current-stack="stack.name || ''" />
            <MissingVolumesDialog ref="missingVolumesDialog" />

            <!-- Apply x-dockge.zfs to an existing dataset -->
            <BModal
                v-model="showApplyRecipe"
                :title="$t('applyRecipeTitle')"
                :okTitle="$t('applyRecipeConfirm')"
                :cancelTitle="$t('cancel')"
                @ok="applyRecipe"
            >
                <template v-if="applyRecipeVolume">
                    <p>{{ $t("applyRecipeIntro", [ applyRecipeVolume.relative, applyRecipeVolume.dataset ]) }}</p>
                    <ul>
                        <li v-for="item in applyRecipeVolume.differences" :key="item.property">
                            <code>{{ item.property }}</code>: {{ item.actual }} → <b>{{ item.expected }}</b>
                        </li>
                    </ul>
                    <div v-if="applyRecipeVolume.differences.some((item) => item.property === 'recordsize')" class="form-text">{{ $t("applyRecipeRecordsize") }}</div>
                </template>
            </BModal>

            <!-- Folder Dialog -->
            <BModal v-model="showFolderDialog" :title="$t('moveToFolder')" :cancelTitle="$t('cancel')" :okTitle="$t('moveToFolder')" @ok="setFolder">
                <label for="stack-folder" class="form-label">{{ $t("folder") }}</label>
                <input id="stack-folder" v-model="folderInput" type="text" class="form-control" list="stack-folder-list" placeholder="media/arr" @keyup.enter="setFolder(); showFolderDialog = false">
                <datalist id="stack-folder-list">
                    <option v-for="folder in existingFolders" :key="folder" :value="folder" />
                </datalist>
                <div class="form-text">{{ $t("folderHelp") }}</div>
            </BModal>

            <!-- Rename Dialog -->
            <BModal v-model="showRenameDialog" :title="$t('renameStack')" :cancelTitle="$t('cancel')" :okTitle="$t('renameStack')" :okDisabled="!renameNewName || renameNewName === stack.name" @ok="renameStack">
                <label for="rename-stack" class="form-label">{{ $t("newStackName") }}</label>
                <input id="rename-stack" v-model="renameNewName" type="text" class="form-control" @input="renameNewName = renameNewName.toLowerCase()" @keyup.enter="renameStack(); showRenameDialog = false">
                <div class="form-text">{{ $t("Lowercase only") }}</div>

                <div class="alert alert-warning mt-3 mb-0">
                    {{ $t("renameStackWarning") }}
                </div>

                <div v-if="renameVolumes.length > 0" class="mt-3">
                    <p class="mb-2">
                        {{ $t("renameStackVolumesWarning") }}
                        <code v-for="volume in renameVolumes" :key="volume" class="me-2">{{ volume }}</code>
                    </p>
                    <div class="form-check">
                        <input id="rename-keep-volumes" v-model="renameKeepVolumes" class="form-check-input" type="checkbox">
                        <label class="form-check-label" for="rename-keep-volumes">{{ $t("renameStackKeepVolumes") }}</label>
                    </div>
                </div>

                <div v-if="renameBoundVolumes.length > 0" class="alert alert-danger mt-3 mb-0">{{ $t("renameStackBoundVolumes", [ renameBoundVolumes.join(", ") ]) }}</div>
                <div v-if="renameAnonymousVolumes.length > 0" class="alert alert-danger mt-3 mb-0">
                    {{ $t("renameStackAnonymousVolumes", [ renameAnonymousVolumes.map((volume) => `${volume.uses[0].service}: ${volume.uses[0].target}`).join(", ") ]) }}
                </div>

                <div v-if="renameBindRewrites.length > 0" class="mt-3">
                    <p class="mb-2">{{ $t("renameStackBindsRewritten") }}</p>
                    <ul class="mb-0">
                        <li v-for="bind in renameBindRewrites" :key="bind.path.join('/')">
                            <code>{{ bind.from }}</code> &rarr; <code>{{ bind.to }}</code> ({{ bind.service }})
                        </li>
                    </ul>
                </div>

                <div v-if="renameBindSkipped.length > 0" class="alert alert-danger mt-3 mb-0">
                    <p class="mb-2">{{ $t("renameStackBindsVariables") }}</p>
                    <ul class="mb-0">
                        <li v-for="bind in renameBindSkipped" :key="bind.service + bind.source">
                            <code>{{ bind.source }}</code> ({{ bind.service }})
                        </li>
                    </ul>
                </div>
            </BModal>

            <!-- Delete Dialog -->
            <BModal v-model="showDeleteDialog" :title="$t('deleteStack')" :cancelTitle="$t('cancel')" :okTitle="keepDatasets ? $t('deleteStackKeepButton') : $t('deleteStack')" :okVariant="keepDatasets ? 'primary' : 'danger'" :okDisabled="!deleteReady" @ok="deleteDialog">
                <template v-if="deleteInfo && deleteInfo.datasets.length > 0">
                    <div class="form-check mb-2">
                        <input id="delete-destroy" v-model="deleteMode" class="form-check-input" type="radio" value="destroy" :disabled="!deleteInfo.canDestroy">
                        <label class="form-check-label fw-bold" for="delete-destroy">{{ $t("deleteStackDestroy") }}</label>
                    </div>
                    <div v-if="deleteMode === 'destroy'" class="alert alert-danger small delete-warning">
                        <div class="mb-2">{{ $t("deleteStackDestroyWarning") }}</div>
                        <div v-for="dataset in deleteInfo.datasets" :key="dataset"><code>{{ dataset }}</code></div>
                        <div v-if="deleteInfo.snapshots" class="mt-2">{{ $tc("deleteStackSnapshots", deleteInfo.snapshots) }}</div>
                    </div>
                    <div v-if="!deleteInfo.canDestroy && deleteInfo.reason" class="form-text text-warning mb-2">{{ deleteInfo.reason }}</div>
                    <div class="form-check mb-2">
                        <input id="delete-keep" v-model="deleteMode" class="form-check-input" type="radio" value="keep">
                        <label class="form-check-label" for="delete-keep">{{ $t("deleteStackKeep") }}</label>
                    </div>
                </template>
                <template v-else>
                    {{ $t("deleteStackMsg") }}
                </template>

                <!-- Docker volumes: kept, unless asked -->
                <div v-if="removableVolumes.length > 0 && !keepDatasets" class="mt-3">
                    <div class="mb-1">{{ $t("deleteStackVolumes") }}</div>
                    <ul class="mb-2">
                        <li v-for="volume in removableVolumes" :key="volume.name" class="volume-name">
                            <template v-if="volume.type === 'anonymous'">{{ volume.uses[0].service }}: {{ volume.uses[0].target }} [{{ $t("volumeType_anonymous") }}]</template>
                            <code v-else>{{ volume.name }}</code>
                            <template v-if="volume.size !== null"> ({{ formatBytes(volume.size) }})</template>
                            <template v-if="volume.type === 'bind' || volume.type === 'network'"> — {{ $t("deleteStackVolumeReference", [ volume.location ]) }}</template>
                        </li>
                    </ul>
                    <div class="form-check">
                        <input id="delete-volumes" v-model="deleteVolumes" class="form-check-input" type="checkbox">
                        <label class="form-check-label" for="delete-volumes">{{ $t("deleteStackVolumesToo") }}</label>
                    </div>
                    <div v-if="!deleteVolumes" class="form-text">{{ $t("deleteStackVolumesKept") }}</div>
                </div>

                <template v-if="deleteNeedsName">
                    <label class="form-label mt-3" for="delete-confirm">{{ $t("deleteStackTypeName") }}</label>
                    <input id="delete-confirm" v-model="deleteConfirm" class="form-control" autocomplete="off" :placeholder="stack.name" />
                </template>
            </BModal>
        </div>
    </transition>
</template>

<script>
import CodeMirror from "vue-codemirror6";
import { yaml } from "@codemirror/lang-yaml";
import { python } from "@codemirror/lang-python";
import { dracula as editorThemeDark, tomorrow as editorThemeLight } from "thememirror";
import { lineNumbers, EditorView } from "@codemirror/view";
import { parseDocument, Document, isMap, isScalar, Scalar } from "yaml";

import { FontAwesomeIcon } from "@fortawesome/vue-fontawesome";
import {
    COMBINED_TERMINAL_COLS,
    COMBINED_TERMINAL_ROWS,
    copyYAMLComments,
    getCombinedTerminalName,
    getComposeTerminalName,
    getServiceLogTerminalName,
    PROGRESS_TERMINAL_ROWS,
    RUNNING
} from "../../../common/util-common";
import { BModal } from "bootstrap-vue-next";
import NetworkInput from "../components/NetworkInput.vue";
import ExpandableBox from "../components/ExpandableBox.vue";
import PathPicker from "../components/PathPicker.vue";
import MissingVolumesDialog from "../components/MissingVolumesDialog.vue";
import StackSnapshots from "../components/StackSnapshots.vue";
import StackStorage from "../components/StackStorage.vue";
import { formatBytes } from "../util-frontend";
import StackVolumes from "../components/StackVolumes.vue";
import StackFiles from "../components/StackFiles.vue";
import InterpolationProblems from "../components/InterpolationProblems.vue";
import { interpolateConfig, readVariables } from "../../../common/compose-interpolation";
import { ref } from "vue";
import { useToast } from "vue-toastification";
const toast = useToast();

const template = `
services:
  nginx:
    image: nginx:latest
    restart: unless-stopped
    ports:
      - "8080:80"
`;
const envDefault = "# VARIABLE=value #comment";

let yamlErrorTimeout = null;

/**
 * Quote owner and mode of x-dockge.zfs: unquoted, 999:999 is a number for YAML 1.1 parsers (base 60)
 * and 0700 loses its leading zero
 * @param {Document} doc YAML document
 * @returns {void}
 */
function quoteZfsRecipe(doc) {
    const zfs = doc.getIn([ "x-dockge", "zfs" ], true);
    if (!isMap(zfs)) {
        return;
    }
    for (const item of zfs.items) {
        if (!isMap(item.value)) {
            continue;
        }
        for (const key of [ "owner", "mode" ]) {
            const node = item.value.get(key, true);
            if (isScalar(node)) {
                node.value = String(node.value);
                node.type = Scalar.QUOTE_DOUBLE;
            }
        }
    }
}

let serviceStatusTimeout = null;
let stackStorageTimeout = null;
let dockerStatsTimeout = null;

export default {
    components: {
        NetworkInput,
        ExpandableBox,
        PathPicker,
        MissingVolumesDialog,
        StackSnapshots,
        StackStorage,
        StackVolumes,
        StackFiles,
        InterpolationProblems,
        FontAwesomeIcon,
        CodeMirror,
        BModal,
    },
    provide() {
        return {
            // Used by the volume path picker (ArrayInput)
            composeEndpoint: () => this.endpoint,
            // ZFS labels of the volume rows (ArrayInput), null when the stacks folder is not on ZFS
            composeVolumeStorage: (source) => this.volumeStorage(source),
            // What happens to a missing ./xxx volume at the next deploy (ArrayInput labels)
            composeMissingVolumesRule: () => this.missingVolumesRule,
            // Name of the stack, for the path picker (paths inside it become ./relative)
            composeStackName: () => this.stack.name || "",
            composeToStackRelative: (picked) => this.toStackRelative(picked),
            // Ask to apply x-dockge.zfs to an existing dataset (ArrayInput, badge "≠ x-dockge.zfs")
            composeAskApplyRecipe: (volume) => this.askApplyRecipe(volume),
            // New volume from the path picker: write its properties in x-dockge.zfs
            composeSetVolumeRecipe: (name, recipe) => this.setVolumeRecipe(name, recipe),
            // The stack is (or will be) a dataset and Dockge can create its volumes as datasets
            composeIsZfsStack: () => !!(this.stackStorage?.canCreateDatasets || (this.isAdd && this.storageStatus?.canCreate && this.createAsDataset)),
        };
    },
    beforeRouteUpdate(to, from, next) {
        this.exitConfirm(next);
    },
    beforeRouteLeave(to, from, next) {
        this.exitConfirm(next);
    },
    setup() {
        const editorFocus = ref(false);

        const focusEffectHandler = (state, focusing) => {
            editorFocus.value = focusing;
            return null;
        };

        const focusEffect = EditorView.focusChangeEffect.of(focusEffectHandler);
        const yamlLanguage = yaml();
        const envLanguage = python();
        const lineNumbersExtension = lineNumbers();

        return {
            focusEffect,
            yamlLanguage,
            envLanguage,
            lineNumbersExtension,
            editorFocus,
        };
    },
    yamlDoc: null,  // For keeping the yaml comments
    data() {
        return {
            jsonConfig: {},
            envsubstJSONConfig: {},
            // Variables of compose.yaml without a value (see common/compose-interpolation.ts)
            interpolationProblems: [],
            globalENV: "",
            consoleEnabled: false,
            yamlError: "",
            processing: true,
            showProgressTerminal: false,
            progressTerminalRows: PROGRESS_TERMINAL_ROWS,
            combinedTerminalRows: COMBINED_TERMINAL_ROWS,
            combinedTerminalCols: COMBINED_TERMINAL_COLS,
            stack: {

            },
            serviceStatusList: {},
            dockerStats: {},
            isEditMode: false,
            submitted: false,
            showDeleteDialog: false,
            // ZFS: what deleting the stack destroys, and the choice keep / destroy
            deleteInfo: null,
            deleteVolumes: false,
            deleteMode: "destroy",
            deleteConfirm: "",
            newContainerName: "",
            stopServiceStatusTimeout: false,
            stopDockerStatsTimeout: false,
            // Service whose logs are shown in the terminal, "" = all services
            logService: "",
            showRenameDialog: false,
            showFolderDialog: false,
            // The .env is blurred until revealed (it usually contains passwords)
            envRevealed: false,
            folderInput: "",
            renameNewName: "",
            renameVolumes: [],
            renameKeepVolumes: true,
            renameBindRewrites: [],
            renameBindSkipped: [],
            // ZFS (read-only): status of the stacks folder of the endpoint, datasets of the bind mounts
            storageStatus: null,
            stackStorage: null,
            stackVolumes: [],
            renameBoundVolumes: [],
            zfsSettings: null,
            showApplyRecipe: false,
            applyRecipeVolume: null,
            createAsDataset: true,
        };
    },
    computed: {
        // The dark theme (dracula) is unreadable on the white background of the light theme
        editorTheme() {
            return this.$root.isDark ? editorThemeDark : editorThemeLight;
        },

        extensions() {
            return [ this.editorTheme, this.yamlLanguage, this.lineNumbersExtension, this.focusEffect ];
        },

        extensionsEnv() {
            return [ this.editorTheme, this.envLanguage, this.lineNumbersExtension, this.focusEffect ];
        },

        /** Problems outside the services: the others are shown in the box of their service */
        otherInterpolationProblems() {
            return this.interpolationProblems.filter((problem) => problem.path[0] !== "services");
        },

        /**
         * Host folders of the bind mounts with absolute paths outside the stack folder (shortcuts of the file manager)
         * @returns {string[]} Paths
         */
        fileVolumeRoots() {
            const services = this.envsubstJSONConfig?.services;
            if (!services || typeof services !== "object") {
                return [];
            }
            const stackDir = this.storageStatus ? `${this.storageStatus.stacksDir}/${this.stack.name}` : null;
            const system = /^\/(etc|dev|proc|sys|run|var\/run|var\/lib\/docker|usr|lib|bin|sbin|boot)(\/|$)/;
            const roots = new Set();
            for (const service of Object.values(services)) {
                for (const volume of Array.isArray(service?.volumes) ? service.volumes : []) {
                    let source = null;
                    if (typeof volume === "string") {
                        const index = volume.indexOf(":");
                        source = index > 0 ? volume.slice(0, index) : null;
                    } else if (volume && volume.type === "bind") {
                        source = volume.source;
                    }
                    if (typeof source === "string" && source.startsWith("/") && !system.test(source) && !(stackDir && (source === stackDir || source.startsWith(stackDir + "/")))) {
                        roots.add(source.replace(/\/+$/, ""));
                    }
                }
            }
            return [ ...roots ].sort();
        },

        /** Delete dialog of a stack with datasets: remove only the containers */
        keepDatasets() {
            return this.deleteInfo?.datasets?.length > 0 && this.deleteMode === "keep";
        },

        deleteReady() {
            return !this.deleteNeedsName || this.deleteConfirm === this.stack.name;
        },

        /** Data that cannot be recovered: datasets with their snapshots, or Docker volumes */
        deleteNeedsName() {
            if (this.keepDatasets) {
                return false;
            }
            return this.deleteInfo?.datasets?.length > 0 || (this.deleteVolumes && this.removableVolumes.length > 0);
        },

        /** Docker volumes that belong only to this stack */
        removableVolumes() {
            return this.stackVolumes.filter((volume) => volume.removable);
        },

        /** Their data is not found by the containers created again by a rename */
        renameAnonymousVolumes() {
            return this.stackVolumes.filter((volume) => volume.type === "anonymous" && volume.exists);
        },

        /**
         * What the next deploy does with a missing ./xxx volume: "ask", "dataset", "directory",
         * or null when Dockge does not intervene (Docker creates a folder)
         */
        missingVolumesRule() {
            if (!this.stackStorage?.canCreateDatasets || !this.zfsSettings) {
                return null;
            }
            return this.zfsSettings.missingVolumes;
        },

        endpointDisplay() {
            return this.$root.endpointDisplayFunction(this.endpoint);
        },

        urls() {
            if (!this.envsubstJSONConfig["x-dockge"] || !this.envsubstJSONConfig["x-dockge"].urls || !Array.isArray(this.envsubstJSONConfig["x-dockge"].urls)) {
                return [];
            }

            let urls = [];
            for (const url of this.envsubstJSONConfig["x-dockge"].urls) {
                let display;
                try {
                    let obj = new URL(url);
                    let pathname = obj.pathname;
                    if (pathname === "/") {
                        pathname = "";
                    }
                    display = obj.host + pathname + obj.search;
                } catch (e) {
                    display = url;
                }

                urls.push({
                    display,
                    url,
                });
            }
            return urls;
        },

        isAdd() {
            return this.$route.path === "/compose" && !this.submitted;
        },

        /**
         * Get the stack from the global stack list, because it may contain more real-time data like status
         * @return {*}
         */
        globalStack() {
            return this.$root.completeStackList[this.stack.name + "_" + this.endpoint];
        },

        /** How many stacks of this endpoint have a compose file that has lost the folder */
        folderMismatchCount() {
            return Object.values(this.$root.completeStackList)
                .filter((stack) => (stack.endpoint || "") === (this.endpoint || "") && stack.folderMismatch).length;
        },

        status() {
            return this.globalStack?.status;
        },

        envConcealed() {
            return !this.isEditMode && !this.envRevealed;
        },

        /** Result of the last image update check of this stack */
        imageUpdates() {
            return this.globalStack?.imageUpdates ?? null;
        },

        active() {
            return this.status === RUNNING;
        },

        terminalName() {
            if (!this.stack.name) {
                return "";
            }
            return getComposeTerminalName(this.endpoint, this.stack.name);
        },

        combinedTerminalName() {
            if (!this.stack.name) {
                return "";
            }
            return getCombinedTerminalName(this.endpoint, this.stack.name);
        },

        /**
         * Folders already used by the stacks of the same endpoint, including parent folders
         * @returns {string[]} Folder paths
         */
        existingFolders() {
            const set = new Set();
            for (const stack of Object.values(this.$root.completeStackList)) {
                if ((stack.endpoint || "") !== (this.endpoint || "") || !stack.folder) {
                    continue;
                }
                const parts = stack.folder.split("/");
                for (let i = 1; i <= parts.length; i++) {
                    set.add(parts.slice(0, i).join("/"));
                }
            }
            return [ ...set ].sort();
        },

        logTerminalName() {
            if (!this.stack.name) {
                return "";
            }
            if (this.logService === "") {
                return this.combinedTerminalName;
            }
            return getServiceLogTerminalName(this.endpoint, this.stack.name, this.logService);
        },

        serviceNames() {
            if (!this.jsonConfig.services || typeof this.jsonConfig.services !== "object") {
                return [];
            }
            return Object.keys(this.jsonConfig.services);
        },

        networks() {
            return this.jsonConfig.networks;
        },

        endpoint() {
            return this.stack.endpoint || this.$route.params.endpoint || "";
        },

        url() {
            if (this.stack.endpoint) {
                return `/compose/${this.stack.name}/${this.stack.endpoint}`;
            } else {
                return `/compose/${this.stack.name}`;
            }
        },
    },
    watch: {
        "stack.composeYAML": {
            handler() {
                if (this.editorFocus) {
                    console.debug("yaml code changed");
                    this.yamlCodeChange();
                }
                this.scheduleStackStorage();
            },
            deep: true,
        },

        isEditMode() {
            this.scheduleStackStorage();
        },

        // Started, stopped or removed: volumes may have been created
        status() {
            this.loadStackVolumes();
        },

        endpoint() {
            this.loadStorageStatus();
            this.loadGlobalENV();
        },

        "stack.composeENV": {
            handler() {
                if (this.editorFocus) {
                    console.debug("env code changed");
                    this.yamlCodeChange();
                }
            },
            deep: true,
        },

        jsonConfig: {
            handler() {
                // jsonConfig was just parsed from the YAML text (load, typing, discard...):
                // do not write it back, it would reformat the user's file and drop its style
                if (this.jsonConfigFromYAML) {
                    this.jsonConfigFromYAML = false;
                    return;
                }

                if (!this.editorFocus) {
                    console.debug("jsonConfig changed");

                    let doc = new Document(this.jsonConfig);

                    // Stick back the yaml comments
                    if (this.yamlDoc) {
                        copyYAMLComments(doc, this.yamlDoc);
                    }
                    quoteZfsRecipe(doc);

                    this.stack.composeYAML = doc.toString();
                    this.yamlDoc = doc;
                }
            },
            deep: true,
        },

        $route(to, from) {

        }
    },
    mounted() {
        if (this.isAdd) {
            this.processing = false;
            this.isEditMode = true;

            let composeYAML;
            let composeENV;

            if (this.$root.composeTemplate) {
                composeYAML = this.$root.composeTemplate;
                this.$root.composeTemplate = "";
            } else {
                composeYAML = template;
            }
            if (this.$root.envTemplate) {
                composeENV = this.$root.envTemplate;
                this.$root.envTemplate = "";
            } else {
                composeENV = envDefault;
            }

            // Default Values
            this.stack = {
                name: "",
                composeYAML,
                composeENV,
                isManagedByDockge: true,
                endpoint: "",
            };

            this.yamlCodeChange();

        } else {
            this.stack.name = this.$route.params.stackName;
            this.loadStack();
        }

        this.requestServiceStatus();
        this.requestDockerStats();
        this.loadStorageStatus();
        this.loadGlobalENV();
        this.$root.emitAgent(this.endpoint, "checkMainTerminal", (res) => {
            this.consoleEnabled = res.ok;
        });
    },
    unmounted() {
        clearTimeout(stackStorageTimeout);

    },
    methods: {
        formatBytes,

        startServiceStatusTimeout() {
            clearTimeout(serviceStatusTimeout);
            serviceStatusTimeout = setTimeout(async () => {
                this.requestServiceStatus();
            }, 5000);
        },

        startDockerStatsTimeout() {
            clearTimeout(dockerStatsTimeout);
            dockerStatsTimeout = setTimeout(async () => {
                this.requestDockerStats();
            }, 5000);
        },

        requestServiceStatus() {
            // Do not request if it is add mode
            if (this.isAdd) {
                return;
            }

            this.$root.emitAgent(this.endpoint, "serviceStatusList", this.stack.name, (res) => {
                if (res.ok) {
                    this.serviceStatusList = res.serviceStatusList;
                }
                if (!this.stopServiceStatusTimeout) {
                    this.startServiceStatusTimeout();
                }
            });
        },

        requestDockerStats() {
            this.$root.emitAgent(this.endpoint, "dockerStats", (res) => {
                if (res.ok) {
                    this.dockerStats = res.dockerStats;
                }
                if (!this.stopDockerStatsTimeout) {
                    this.startDockerStatsTimeout();
                }
            });
        },

        exitConfirm(next) {
            if (this.isEditMode) {
                if (confirm(this.$t("confirmLeaveStack"))) {
                    this.exitAction();
                    next();
                } else {
                    next(false);
                }
            } else {
                this.exitAction();
                next();
            }
        },

        exitAction() {
            console.log("exitAction");
            this.stopServiceStatusTimeout = true;
            this.stopDockerStatsTimeout = true;
            clearTimeout(serviceStatusTimeout);
            clearTimeout(dockerStatsTimeout);

            // Leave Combined Terminal
            console.debug("leaveCombinedTerminal", this.endpoint, this.stack.name);
            this.$root.emitAgent(this.endpoint, "leaveCombinedTerminal", this.stack.name, () => {});

            // Leave the log terminal of a single service
            if (this.logService) {
                this.$root.emitAgent(this.endpoint, "leaveLogTerminal", this.stack.name, this.logService, () => {});
            }
        },

        /**
         * Show the logs of all services ("") or of a single service
         * @param {string} serviceName Service name
         * @returns {void}
         */
        selectLogService(serviceName) {
            if (serviceName === this.logService || !this.stack.name) {
                return;
            }

            this.$root.emitAgent(this.endpoint, "leaveLogTerminal", this.stack.name, this.logService, () => {});
            this.logService = serviceName;

            // Wait for the new <Terminal> to be mounted and bound, so it receives the output from the very beginning
            this.$nextTick(() => {
                this.$root.emitAgent(this.endpoint, "joinLogTerminal", this.stack.name, serviceName, (res) => {
                    if (!res.ok) {
                        this.$root.toastRes(res);
                    }
                });
            });
        },

        loadStorageStatus() {
            const endpoint = this.endpoint;
            this.$root.emitAgent(endpoint, "getStorageStatus", (res) => {
                if (endpoint !== this.endpoint) {
                    return;
                }
                this.storageStatus = res.ok ? res.status : null;
                this.scheduleStackStorage(0);
                if (this.storageStatus?.canCreate) {
                    this.$root.emitAgent(endpoint, "getZfsSettings", (settingsRes) => {
                        if (settingsRes.ok && endpoint === this.endpoint) {
                            this.zfsSettings = settingsRes.settings;
                            this.createAsDataset = settingsRes.settings.newStacksAsDatasets;
                        }
                    });
                }
            });
        },

        /**
         * Run deployStack / startStack / updateStack; when the backend stops because some ./xxx volumes are missing,
         * ask what to create and run it again
         * @param {string} eventName Socket event
         * @param {Array} args Arguments before the options
         * @param {object} options Options (dataset, missingVolumes)
         * @param {Function} done Called with the final response
         * @returns {void}
         */
        emitWithVolumes(eventName, args, options, done) {
            this.$root.emitAgent(this.endpoint, eventName, ...args, options, async (res) => {
                const missing = Array.isArray(res.missingVolumes) ? res.missingVolumes : [];
                const otherStacks = Array.isArray(res.otherStackBinds) ? res.otherStackBinds : [];
                if (!res.ok && (missing.length > 0 || otherStacks.length > 0)) {
                    if (res.saved && this.isAdd) {
                        // The new stack was saved: the next attempt is not an "add" any more
                        this.submitted = true;
                        args = args.map((arg, index) => (eventName === "deployStack" && index === 3 ? false : arg));
                    }
                    const choice = await this.$refs.missingVolumesDialog.open(missing, otherStacks);
                    if (choice) {
                        this.emitWithVolumes(eventName, args, {
                            ...options,
                            ...(choice.missingVolumes ? { missingVolumes: choice.missingVolumes } : {}),
                            ...(choice.acceptOtherStacks ? { acceptOtherStacks: true } : {}),
                        }, done);
                        return;
                    }
                    done({
                        ok: false,
                        msg: "missingVolumesCancelled",
                        msgi18n: true,
                    });
                    return;
                }
                done(res);
            });
        },

        /**
         * Reload the datasets of the bind mounts, after the user stops typing.
         * In edit mode the draft is analyzed; otherwise the saved stack (docker compose config resolves the variables).
         * @param {number} delay Milliseconds
         * @returns {void}
         */
        scheduleStackStorage(delay = 800) {
            clearTimeout(stackStorageTimeout);
            if (!this.storageStatus?.zfs || !/^[a-z0-9_-]+$/.test(this.stack.name || "")) {
                this.stackStorage = null;
                return;
            }
            stackStorageTimeout = setTimeout(() => {
                const endpoint = this.endpoint;
                const name = this.stack.name;
                const draft = this.isEditMode ? this.stack.composeYAML : null;
                this.$root.emitAgent(endpoint, "getStackStorage", name, draft, (res) => {
                    if (endpoint !== this.endpoint || name !== this.stack.name) {
                        return;
                    }
                    this.stackStorage = res.ok ? res.storage : null;
                });
            }, delay);
        },

        /**
         * Named volumes, anonymous volumes and tmpfs of the saved stack. The sizes come later: Docker needs time.
         * @returns {void}
         */
        loadStackVolumes() {
            const endpoint = this.endpoint;
            const name = this.stack.name;
            if (!name || this.isAdd) {
                return;
            }
            const load = (sizes, done) => this.$root.emitAgent(endpoint, "getStackVolumes", name, sizes, (res) => {
                if (endpoint !== this.endpoint || name !== this.stack.name || !res.ok) {
                    return;
                }
                const known = new Map(this.stackVolumes.map((volume) => [ volume.name, volume.size ]));
                this.stackVolumes = res.volumes.map((volume) => ({
                    ...volume,
                    size: volume.size ?? known.get(volume.name) ?? null,
                }));
                done?.();
            });
            load(false, () => {
                if (this.stackVolumes.some((volume) => volume.exists)) {
                    load(true);
                }
            });
        },

        /**
         * Storage of a bind source as written in a volume row ("./library", "/mnt/tank/media")
         * @param {string} source Host part of the volume
         * @returns {object|null} Entry of getStackStorage
         */
        /**
         * A conversion / adoption changed the datasets and maybe compose.yaml
         * @returns {void}
         */
        onStorageChanged() {
            this.loadStack();
            this.scheduleStackStorage(0);
        },

        setVolumeRecipe(name, recipe) {
            if (!this.jsonConfig["x-dockge"] || typeof this.jsonConfig["x-dockge"] !== "object") {
                this.jsonConfig["x-dockge"] = {};
            }
            const xDockge = this.jsonConfig["x-dockge"];
            if (!xDockge.zfs || typeof xDockge.zfs !== "object") {
                xDockge.zfs = {};
            }
            xDockge.zfs[name] = {
                ...(xDockge.zfs[name] ?? {}),
                ...recipe,
            };
        },

        askApplyRecipe(volume) {
            if (!volume?.differences?.length || !volume.relative) {
                return;
            }
            this.applyRecipeVolume = volume;
            this.showApplyRecipe = true;
        },

        applyRecipe() {
            const volume = this.applyRecipeVolume;
            const properties = {};
            for (const item of volume.differences) {
                properties[item.property] = item.expected;
            }
            this.$root.emitAgent(this.endpoint, "setDatasetProperties", this.stack.name, volume.relative, properties, (res) => {
                this.$root.toastRes(res);
                this.scheduleStackStorage(0);
            });
        },

        /**
         * A path inside the folder of this stack becomes ./relative (it follows the stack when renamed)
         * @param {string} picked Absolute path
         * @returns {string} Path to insert
         */
        toStackRelative(picked) {
            if (!this.storageStatus || !this.stack.name) {
                return picked;
            }
            const stackDir = `${this.storageStatus.stacksDir}/${this.stack.name}`;
            if (picked.startsWith(stackDir + "/")) {
                return "./" + picked.slice(stackDir.length + 1);
            }
            return picked;
        },

        volumeStorage(source) {
            if (!this.stackStorage || !source) {
                return null;
            }
            const normalized = source.replace(/\/+$/, "") || source;
            return this.stackStorage.volumes.find((volume) =>
                volume.source === source || volume.source === normalized || volume.hostPath === normalized || volume.relative === normalized
            ) ?? null;
        },

        bindTerminal() {
            this.$refs.progressTerminal?.bind(this.endpoint, this.terminalName);
        },

        /** The Global .env of the endpoint, to replace the variables of compose.yaml */
        loadGlobalENV() {
            this.$root.emitAgent(this.endpoint, "getGlobalENV", (res) => {
                if (res.ok && res.globalENV !== this.globalENV) {
                    this.globalENV = res.globalENV;
                    if (this.stack.composeYAML) {
                        this.yamlCodeChange();
                    }
                }
            });
        },

        loadStack() {
            this.processing = true;
            this.$root.emitAgent(this.endpoint, "getStack", this.stack.name, (res) => {
                if (res.ok) {
                    this.stack = res.stack;
                    this.yamlCodeChange();
                    this.loadStackVolumes();
                    this.processing = false;
                    this.bindTerminal();
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        deployStack() {
            this.processing = true;

            if (!this.jsonConfig.services) {
                this.$root.toastError("No services found in compose.yaml");
                this.processing = false;
                return;
            }

            // Check if services is object
            if (typeof this.jsonConfig.services !== "object") {
                this.$root.toastError("Services must be an object");
                this.processing = false;
                return;
            }

            let serviceNameList = Object.keys(this.jsonConfig.services);

            // Set the stack name if empty, use the first container name
            if (!this.stack.name && serviceNameList.length > 0) {
                let serviceName = serviceNameList[0];
                let service = this.jsonConfig.services[serviceName];

                if (service && service.container_name) {
                    this.stack.name = service.container_name;
                } else {
                    this.stack.name = serviceName;
                }
            }

            this.bindTerminal();

            const options = this.isAdd && this.storageStatus?.canCreate ? { dataset: this.createAsDataset } : {};
            this.emitWithVolumes("deployStack", [ this.stack.name, this.stack.composeYAML, this.stack.composeENV, this.isAdd ], options, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
                this.warnLostKeys(res);

                if (res.ok) {
                    this.isEditMode = false;
                    this.$router.push(this.url);
                } else if (this.submitted && !this.$route.params.stackName) {
                    // Saved but not deployed (volumes cancelled): open the saved stack
                    this.isEditMode = false;
                    this.$router.push(this.url);
                }
            });
        },

        saveStack() {
            this.processing = true;

            const options = this.isAdd && this.storageStatus?.canCreate ? { dataset: this.createAsDataset } : {};
            this.$root.emitAgent(this.stack.endpoint, "saveStack", this.stack.name, this.stack.composeYAML, this.stack.composeENV, this.isAdd, options, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
                this.warnLostKeys(res);

                if (res.ok) {
                    this.isEditMode = false;
                    this.$router.push(this.url);
                }
            });
        },

        startStack() {
            this.processing = true;

            this.emitWithVolumes("startStack", [ this.stack.name ], {}, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
            });
        },

        stopStack() {
            this.processing = true;

            this.$root.emitAgent(this.endpoint, "stopStack", this.stack.name, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
            });
        },

        downStack() {
            this.processing = true;

            this.$root.emitAgent(this.endpoint, "downStack", this.stack.name, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
            });
        },

        restartStack() {
            this.processing = true;

            this.$root.emitAgent(this.endpoint, "restartStack", this.stack.name, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
            });
        },

        updateStack() {
            this.processing = true;

            this.emitWithVolumes("updateStack", [ this.stack.name ], {}, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
                // The update may have taken an automatic snapshot (and deleted the oldest ones)
                this.$refs.snapshots?.load();
            });
        },

        /**
         * Pick a folder of the host and insert it at the cursor of the compose.yaml editor
         * @returns {Promise<void>}
         */
        async insertHostPath() {
            const view = this.$refs.editor?.view;
            let picked = await this.$refs.pathPicker.open("");
            if (!picked || !view) {
                return;
            }
            picked = this.toStackRelative(picked);
            view.dispatch(view.state.replaceSelection(picked));
            view.focus();
            this.$nextTick(() => this.yamlCodeChange());
        },

        checkImageUpdates() {
            this.processing = true;
            this.$root.emitAgent(this.endpoint, "checkImageUpdates", this.stack.name, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
            });
        },

        openFolderDialog() {
            this.folderInput = this.globalStack?.folder ?? "";
            this.showFolderDialog = true;
        },

        setFolder() {
            this.$root.emitAgent(this.endpoint, "setStackFolder", this.stack.name, this.folderInput, (res) => {
                if (!res.ok) {
                    this.$root.toastRes(res);
                    return;
                }
                // The compose file changed on disk, reload it unless the user is editing
                if (!this.isEditMode) {
                    this.loadStack();
                }
            });
        },

        /**
         * The compose file has lost the folder: write it again or leave the folder
         * @param {string|null} name Stack name, null for all the stacks of this endpoint
         * @param {string} action compose / remove
         * @returns {void}
         */
        alignFolder(name, action) {
            this.processing = true;
            this.$root.emitAgent(this.endpoint, "alignStackFolder", name, action, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
                if (!this.isEditMode) {
                    this.loadStack();
                }
            });
        },

        /**
         * Tell if the saved compose file does not have some entries of x-dockge any more
         * @param {object} res Response of saveStack / deployStack
         * @returns {void}
         */
        warnLostKeys(res) {
            if (res.lostKeys?.length > 0) {
                toast.warning(this.$t("dockgeKeysLost", [ res.lostKeys.map((key) => "x-dockge." + key).join(", ") ]));
            }
        },

        openRenameDialog() {
            this.renameNewName = this.stack.name;
            this.renameVolumes = [];
            this.renameBoundVolumes = [];
            this.loadStackVolumes();
            this.renameKeepVolumes = true;
            this.renameBindRewrites = [];
            this.renameBindSkipped = [];
            this.showRenameDialog = true;

            this.$root.emitAgent(this.endpoint, "getProjectScopedVolumes", this.stack.name, (res) => {
                if (res.ok) {
                    this.renameVolumes = res.volumes;
                    this.renameBoundVolumes = res.boundVolumes ?? [];
                    this.renameBindRewrites = res.bindMounts?.rewrites ?? [];
                    this.renameBindSkipped = res.bindMounts?.skipped ?? [];
                }
            });
        },

        renameStack() {
            const newName = this.renameNewName.trim();
            if (!newName || newName === this.stack.name) {
                return;
            }

            this.processing = true;
            this.$root.emitAgent(this.endpoint, "renameStack", this.stack.name, newName, this.renameKeepVolumes, (res) => {
                this.processing = false;
                this.$root.toastRes(res);

                if (res.ok) {
                    for (const warning of res.warnings ?? []) {
                        toast.warning(warning, { timeout: false });
                    }
                    if (this.endpoint) {
                        this.$router.push(`/compose/${newName}/${this.endpoint}`);
                    } else {
                        this.$router.push(`/compose/${newName}`);
                    }
                }
            });
        },

        openDeleteDialog() {
            this.deleteInfo = null;
            this.deleteMode = "destroy";
            this.deleteConfirm = "";
            this.deleteVolumes = false;
            this.showDeleteDialog = true;
            this.loadStackVolumes();
            if (this.storageStatus?.zfs) {
                this.$root.emitAgent(this.endpoint, "getStackDeletionInfo", this.stack.name, (res) => {
                    if (res.ok) {
                        this.deleteInfo = res;
                        if (!res.canDestroy) {
                            this.deleteMode = "keep";
                        }
                    }
                });
            }
        },

        deleteDialog() {
            const destroy = this.deleteInfo?.datasets?.length > 0 && this.deleteMode === "destroy";
            const removeVolumes = this.deleteVolumes && !this.keepDatasets ? this.removableVolumes.map((volume) => volume.name) : [];
            const options = {
                ...(destroy ? { destroyDatasets: true } : {}),
                // Exactly the volumes shown in the dialog
                ...(removeVolumes.length > 0 ? { removeVolumes } : {}),
                ...(this.deleteNeedsName ? { confirm: this.deleteConfirm } : {}),
            };
            this.$root.emitAgent(this.endpoint, "deleteStack", this.stack.name, options, (res) => {
                this.$root.toastRes(res);
                for (const { name, error } of res.volumesFailed ?? []) {
                    this.$root.toastError(this.$t("volumeNotDeleted", [ name, error ]));
                }
                // Datasets kept: only the containers were removed, the stack is still there
                if (res.ok && !(res.datasetsKept?.length > 0)) {
                    this.$router.push("/");
                }
            });
        },

        discardStack() {
            this.loadStack();
            this.isEditMode = false;
        },

        yamlToJSON(yaml) {
            let doc = parseDocument(yaml);
            if (doc.errors.length > 0) {
                throw doc.errors[0];
            }

            const config = doc.toJS() ?? {};

            // Check data types
            // "services" must be an object
            if (!config.services) {
                config.services = {};
            }

            if (Array.isArray(config.services) || typeof config.services !== "object") {
                throw new Error("Services must be an object");
            }

            return {
                config,
                doc,
            };
        },

        yamlCodeChange() {
            try {
                let { config, doc } = this.yamlToJSON(this.stack.composeYAML);

                this.yamlDoc = doc;
                this.jsonConfigFromYAML = true;
                this.jsonConfig = config;

                // Same files as docker compose: the Global .env, then the .env of the stack
                const interpolated = interpolateConfig(config, readVariables(this.globalENV, this.stack.composeENV));
                this.envsubstJSONConfig = interpolated.config;
                this.interpolationProblems = interpolated.problems;

                clearTimeout(yamlErrorTimeout);
                this.yamlError = "";
            } catch (e) {
                clearTimeout(yamlErrorTimeout);

                if (this.yamlError) {
                    this.yamlError = e.message;

                } else {
                    yamlErrorTimeout = setTimeout(() => {
                        this.yamlError = e.message;
                    }, 3000);
                }
            }
        },

        enableEditMode() {
            this.isEditMode = true;
        },

        checkYAML() {

        },

        addContainer() {
            this.checkYAML();

            if (this.jsonConfig.services[this.newContainerName]) {
                this.$root.toastError("Container name already exists");
                return;
            }

            if (!this.newContainerName) {
                this.$root.toastError("Container name cannot be empty");
                return;
            }

            this.jsonConfig.services[this.newContainerName] = {
                restart: "unless-stopped",
            };
            this.newContainerName = "";
            let element = this.$refs.containerList.lastElementChild;
            element.scrollIntoView({
                block: "start",
                behavior: "smooth"
            });
        },

        stackNameToLowercase() {
            this.stack.name = this.stack?.name?.toLowerCase();
        },

        startService(serviceName) {
            this.processing = true;

            this.$root.emitAgent(this.endpoint, "startService", this.stack.name, serviceName, (res) => {
                this.processing = false;
                this.$root.toastRes(res);

                if (res.ok) {
                    this.requestServiceStatus(); // Refresh service status
                }
            });
        },

        stopService(serviceName) {
            this.processing = true;

            this.$root.emitAgent(this.endpoint, "stopService", this.stack.name, serviceName, (res) => {
                this.processing = false;
                this.$root.toastRes(res);

                if (res.ok) {
                    this.requestServiceStatus(); // Refresh service status
                }
            });
        },

        restartService(serviceName) {
            this.processing = true;

            this.$root.emitAgent(this.endpoint, "restartService", this.stack.name, serviceName, (res) => {
                this.processing = false;
                this.$root.toastRes(res);

                if (res.ok) {
                    this.requestServiceStatus(); // Refresh service status
                }
            });
        },
    }
};
</script>

<style scoped lang="scss">
@import "../styles/vars.scss";

.delete-warning {
    overflow-wrap: anywhere;
}

.storage-icon,
.storage-muted {
    color: var(--muted-text);

    .dark & {
        color: $dark-font-color;
    }
}

.terminal {
    height: 200px;
}

.editor-box {
    font-family: 'JetBrains Mono', monospace;
    font-size: 14px;
    transition: background-color 0.2s, box-shadow 0.2s;

    // Edit mode must be obvious in the dark theme too (same color as the global .env editor)
    &.edit-mode {
        box-shadow: inset 0 0 0 1px rgba($primary, 0.45);

        .dark & {
            background-color: #2c2f38 !important;
        }
    }

    // Fullscreen: the editor fills the whole box and scrolls internally
    &.fill {
        display: flex;
        flex-direction: column;
        overflow: hidden;

        :deep(.vue-codemirror) {
            flex: 1;
            min-height: 0;
            display: flex;
            flex-direction: column;
        }

        :deep(.cm-editor) {
            flex: 1;
            min-height: 0;
        }

        :deep(.cm-scroller) {
            overflow: auto;
        }
    }
}

.env-box {
    position: relative;

    &.concealed :deep(.vue-codemirror) {
        filter: blur(6px);
        user-select: none;
        pointer-events: none;
    }

    .reveal-button {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        z-index: 2;
        white-space: nowrap;
    }

    // Leave room for the button when the .env has only a line or two
    &.concealed {
        min-height: 80px;
    }
}

.yaml-error {
    color: $danger;
    font-family: 'JetBrains Mono', monospace;
    font-size: 13px;
    white-space: pre-wrap;
}

.log-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

.agent-name {
    font-size: 13px;
    color: var(--muted-text);
}

.volume-name {
    word-break: break-all;
}
</style>
